import { Context, Effect, Option, Schedule, Schema, Stream } from 'effect';
import {
  ClusterSchema,
  Entity,
  MessageStorage,
  Sharding
} from 'effect/cluster';
import { Rpc } from 'effect/rpc';
import type {
  AnyStateMachine,
  AnyStateNode,
  EventFromLogic,
  InputFrom,
  OutputFrom
} from 'xstate';
import { createDurable } from 'xstate/durable';
import type { WorkflowCheckpoint } from './cluster-persistence.ts';
import { saveWakeEffect, TimerWake, wakeRpc } from './cluster-schema.ts';

export interface ClusterCheckpoint {
  version: string;
  checkpoint: WorkflowCheckpoint;
  receipts: Readonly<Record<string, number>>;
}

/** The store must join Cluster message storage's SQL transaction. */
export class ClusterCheckpointStore extends Context.Service<
  ClusterCheckpointStore,
  {
    load(
      type: string,
      id: string
    ): Effect.Effect<ClusterCheckpoint | undefined, unknown>;
    commit(
      type: string,
      id: string,
      expectedRevision: number | undefined,
      next: ClusterCheckpoint
    ): Effect.Effect<void, unknown>;
  }
>()('example/ClusterCheckpointStore') {}

function unsupported(): never {
  throw new Error(
    'This Cluster host supports root machine transitions and timers only.'
  );
}

function assertRootOnly(node: AnyStateNode) {
  if (node.invoke.length) unsupported();
  for (const child of Object.values(node.states)) assertRootOnly(child);
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export function createClusterHost<M extends AnyStateMachine>({
  type,
  machine,
  input,
  event,
  output
}: {
  type: string;
  machine: M;
  input: Schema.Codec<InputFrom<M>, Schema.Json>;
  event: Schema.Codec<EventFromLogic<M>, Schema.Json>;
  output: Schema.ConstraintDecoder<OutputFrom<M>>;
}) {
  const version = JSON.stringify([machine.id, machine.version]);
  assertRootOnly(machine.root);
  const decodeInput = Schema.decodeUnknownEffect(input);
  const decodeEvent = Schema.decodeUnknownEffect(event);
  const commitRpc = {
    success: Schema.Int,
    error: Schema.String
  };
  const entity = Entity.make(type, [
    Rpc.make('Start', {
      ...commitRpc,
      payload: { input: Schema.Json }
    }).annotate(ClusterSchema.Persisted, true),
    Rpc.make('Send', {
      ...commitRpc,
      payload: { requestId: Schema.NonEmptyString, event: Schema.Json },
      primaryKey: ({ requestId }) => requestId
    }).annotate(ClusterSchema.Persisted, true),
    wakeRpc
  ]);

  const checkVersion = (record: ClusterCheckpoint | undefined) =>
    record && record.version !== version
      ? Effect.fail('The checkpoint belongs to a different machine version.')
      : Effect.succeed(record);

  type Command =
    | { type: 'start'; input: InputFrom<M> }
    | { type: 'send'; requestId: string; event: EventFromLogic<M> }
    | { type: 'wake'; wake: TimerWake };

  const toLayer = (options?: Parameters<typeof entity.toLayer>[1]) =>
    entity.toLayer(
      Effect.gen(function* () {
        const address = yield* Entity.CurrentAddress;
        const store = yield* ClusterCheckpointStore;
        const storage = yield* MessageStorage.MessageStorage;
        const sharding = yield* Sharding.Sharding;

        const apply = (command: Command) =>
          storage.withTransaction(
            Effect.gen(function* () {
              const previous = yield* store
                .load(type, address.entityId)
                .pipe(Effect.orDie, Effect.flatMap(checkVersion));
              if (command.type === 'start' && previous) {
                return previous.receipts.start;
              }
              if (command.type !== 'start' && !previous) {
                return yield* Effect.fail('The workflow has not started.');
              }
              const key =
                command.type === 'send'
                  ? `send:${command.requestId}`
                  : command.type;
              if (
                previous &&
                command.type === 'send' &&
                Object.hasOwn(previous.receipts, key)
              ) {
                return previous.receipts[key];
              }
              const previousTimers = previous?.checkpoint.snapshot.timers ?? [];
              const due =
                command.type === 'wake'
                  ? previousTimers.find(
                      (timer) =>
                        timer.occurrence === command.wake.occurrence &&
                        timer.scheduledAt !== undefined &&
                        timer.scheduledAt + timer.delay === command.wake.dueAt
                    )
                  : undefined;
              if (command.type === 'wake' && !due) return false;

              // Use a fresh execution for each SQL transaction. A rollback leaves no
              // in-memory transition or timer state to recover.
              const step = yield* Effect.tryPromise({
                catch: errorText,
                try: async () => {
                  const execution = createDurable<AnyStateMachine>(machine, {
                    executeAction: unsupported,
                    waitForEvent: unsupported,
                    enqueueRootEvent: unsupported,
                    sendEvent: unsupported,
                    runLogic: unsupported,
                    scheduleTimer: () => {},
                    cancelTimer: () => {}
                  });
                  let result: ReturnType<typeof execution.initialTransition>;
                  if (command.type === 'start') {
                    result = execution.initialTransition(command.input);
                  } else {
                    if (!previous)
                      throw new Error('The workflow has not started.');
                    const [current, restored] = execution.restore(
                      previous.checkpoint
                    );
                    await execution.executeEffects(restored);
                    if (current.status !== 'active')
                      throw new Error('The workflow has ended.');
                    if (command.type === 'send') {
                      if (command.event.type.startsWith('xstate.')) {
                        throw new Error(
                          'Internal events cannot be sent by clients.'
                        );
                      }
                      const { status } = current.check(command.event);
                      if (status === 'rejected' || status === 'unhandled') {
                        throw new Error('The workflow rejected the event.');
                      }
                      result = execution.transition(current, command.event);
                    } else {
                      if (!due) throw new Error('Missing timer.');
                      const key =
                        due.id !== undefined
                          ? { id: due.id }
                          : due.seq !== undefined
                            ? { seq: due.seq }
                            : { event: due.event };
                      result = execution.transition(current, {
                        type: 'xstate.timer',
                        occurrence: command.wake.occurrence,
                        ...key
                      });
                    }
                  }
                  const [snapshot, effects] = result;
                  if (Object.keys(snapshot.children).length > 0) unsupported();
                  for (const { descriptor } of effects) {
                    if (
                      descriptor.kind !== 'builtin' ||
                      ![
                        '@xstate.raise',
                        '@xstate.cancel',
                        '@xstate.terminate'
                      ].includes(descriptor.type)
                    )
                      unsupported();
                  }
                  await execution.executeEffects(effects);
                  const checkpoint: WorkflowCheckpoint =
                    execution.checkpoint(snapshot);
                  return checkpoint;
                }
              });

              const revision = step.nextTransitionIndex;
              const receipts = previous?.receipts ?? {};
              yield* store
                .commit(
                  type,
                  address.entityId,
                  previous?.checkpoint.nextTransitionIndex,
                  {
                    version,
                    checkpoint: step,
                    receipts:
                      command.type === 'wake'
                        ? receipts
                        : { ...receipts, [key]: revision }
                  }
                )
                .pipe(Effect.orDie);
              for (const timer of step.snapshot.timers ?? []) {
                if (
                  previousTimers.some(
                    (prior) => prior.occurrence === timer.occurrence
                  )
                )
                  continue;
                if (
                  timer.occurrence === undefined ||
                  timer.scheduledAt === undefined
                ) {
                  return yield* Effect.die(
                    new Error(
                      'The timer has no persisted occurrence or start time.'
                    )
                  );
                }
                yield* saveWakeEffect(
                  new TimerWake({
                    occurrence: timer.occurrence,
                    dueAt: timer.scheduledAt + timer.delay
                  }),
                  address,
                  storage,
                  sharding
                ).pipe(Effect.orDie);
              }
              return revision;
            })
          );

        return entity.of({
          Start: ({ payload }) =>
            decodeInput(payload.input).pipe(
              Effect.mapError(errorText),
              Effect.flatMap((input) => apply({ type: 'start', input })),
              Effect.map(requireRevision)
            ),
          Send: ({ payload }) =>
            decodeEvent(payload.event).pipe(
              Effect.mapError(errorText),
              Effect.flatMap((event) =>
                apply({ type: 'send', requestId: payload.requestId, event })
              ),
              Effect.map(requireRevision)
            ),
          Wake: ({ payload }) =>
            apply({ type: 'wake', wake: payload }).pipe(
              Effect.map((revision) => revision !== false)
            )
        });
      }),
      options
    );

  function requireRevision(reply: number | false) {
    if (reply === false)
      throw new Error('A committed request has no revision.');
    return reply;
  }

  function read(id: string) {
    const snapshot = ClusterCheckpointStore.use((store) =>
      store.load(type, id).pipe(
        Effect.flatMap(checkVersion),
        Effect.map((record) => record?.checkpoint)
      )
    );
    const changes = Stream.fromEffectSchedule(
      snapshot,
      Schedule.spaced('100 millis')
    ).pipe(
      Stream.filter((checkpoint) => checkpoint !== undefined),
      Stream.changesWith(
        (a, b) => a.nextTransitionIndex === b.nextTransitionIndex
      ),
      Stream.takeUntil(({ snapshot }) => snapshot.status !== 'active')
    );
    const join = Stream.runLast(changes).pipe(
      Effect.flatMap((last) => {
        const terminal = Option.getOrThrow(last).snapshot;
        return terminal.status === 'done'
          ? Schema.decodeUnknownEffect(output)(terminal.output).pipe(
              Effect.mapError(errorText)
            )
          : Effect.fail(
              terminal.status === 'error'
                ? errorText(terminal.error)
                : 'The workflow stopped.'
            );
      })
    );
    return { snapshot, changes, join };
  }

  const client = Effect.map(entity.client, (clientFor) => (id: string) => {
    const client = clientFor(id);
    return {
      start: (value: InputFrom<M>) =>
        Schema.encodeEffect(input)(value).pipe(
          Effect.flatMap((input) => client.Start({ input }))
        ),
      send: (requestId: string, value: EventFromLogic<M>) =>
        Schema.encodeEffect(event)(value).pipe(
          Effect.flatMap((event) => client.Send({ requestId, event }))
        ),
      ...read(id)
    };
  });

  return { toLayer, client, read };
}
