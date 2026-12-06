import { Context, Effect, Option, Schedule, Schema, Stream } from 'effect';
import {
  ClusterSchema,
  Entity,
  EntityAddress,
  EntityId,
  EntityType,
  MessageStorage,
  Sharding
} from 'effect/cluster';
import { Rpc } from 'effect/rpc';
import type {
  AnyActor,
  AnyStateMachine,
  AnyStateNode,
  EventFromLogic,
  InputFrom,
  OutputFrom
} from 'xstate';
import { createDurable } from 'xstate/durable';
import type { WorkflowCheckpoint } from './cluster-persistence.ts';
import {
  deliverRpc,
  DurableDelivery,
  saveClusterRequest,
  saveWakeEffect,
  TimerWake,
  wakeRpc
} from './cluster-schema.ts';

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

const clusterSend = Schema.Struct({
  entityType: Schema.NonEmptyString,
  entityId: Schema.NonEmptyString,
  shardGroup: Schema.NonEmptyString,
  event: Schema.Json,
  start: Schema.optionalKey(Schema.Json)
});
const decodeClusterSend = Schema.decodeUnknownSync(clusterSend);

/** Register under the action name sendClusterMessage in the machine setup. */
export function sendClusterMessage(_params: typeof clusterSend.Type): never {
  throw new Error('sendClusterMessage must run in a Cluster host.');
}

function unsupported(): never {
  throw new Error(
    'This Cluster host supports root transitions, timers, durable sends, and a configured remote invocation.'
  );
}

interface RemoteInvocation<TEvent> {
  id: string;
  source: string;
  start(input: unknown): typeof clusterSend.Type;
  cancel(snapshot: unknown): typeof clusterSend.Type;
  completion(event: TEvent, snapshot: unknown): { output: unknown } | undefined;
}

function assertSupported(
  node: AnyStateNode,
  remote?: { id: string; source: string }
) {
  for (const invoke of node.invoke) {
    if (!remote || invoke.id !== remote.id || invoke.src !== remote.source)
      unsupported();
  }
  for (const child of Object.values(node.states))
    assertSupported(child, remote);
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export function createClusterHost<M extends AnyStateMachine>({
  type,
  machine,
  input,
  event,
  output,
  invocation,
  shardGroup = 'default'
}: {
  type: string;
  machine: M;
  input: Schema.Codec<InputFrom<M>, Schema.Json>;
  event: Schema.Codec<EventFromLogic<M>, Schema.Json>;
  output: Schema.ConstraintDecoder<OutputFrom<M>>;
  shardGroup?: string;
  invocation?: RemoteInvocation<EventFromLogic<M>>;
}) {
  const version = JSON.stringify([machine.id, machine.version]);
  assertSupported(machine.root, invocation);
  const remoteFor = (actor: unknown) =>
    invocation &&
    actor !== null &&
    typeof actor === 'object' &&
    'id' in actor &&
    'src' in actor &&
    actor.id === invocation.id &&
    actor.src === invocation.source
      ? invocation
      : undefined;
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
      payload: { requestId: Schema.NonEmptyString, event: Schema.Json }
    }).annotate(ClusterSchema.Persisted, true),
    wakeRpc,
    deliverRpc
  ]).annotate(ClusterSchema.ShardGroup, () => shardGroup);

  const checkVersion = (record: ClusterCheckpoint | undefined) =>
    record && record.version !== version
      ? Effect.fail('The checkpoint belongs to a different machine version.')
      : Effect.succeed(record);

  type Command =
    | { type: 'start'; input: InputFrom<M> }
    | {
        type: 'send' | 'deliver';
        start?: Schema.Json;
        requestId: string;
        event: EventFromLogic<M>;
      }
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
              const bootstrap =
                command.type === 'deliver' ? command.start : undefined;
              if (
                command.type !== 'start' &&
                !previous &&
                bootstrap === undefined
              ) {
                return yield* Effect.fail('The workflow has not started.');
              }
              const initial =
                command.type === 'start'
                  ? { input: command.input }
                  : !previous && bootstrap !== undefined
                    ? {
                        input: yield* decodeInput(bootstrap).pipe(
                          Effect.mapError(errorText)
                        )
                      }
                    : undefined;
              const key =
                'requestId' in command
                  ? `${command.type}:${command.requestId}`
                  : command.type;
              if (
                previous &&
                'requestId' in command &&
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
                  const outgoing: Array<
                    typeof clusterSend.Type & { messageId: string }
                  > = [];
                  let completedChild: AnyActor | undefined;
                  const enqueue = (
                    message: typeof clusterSend.Type,
                    effectId: string
                  ) => {
                    outgoing.push({
                      ...message,
                      messageId: JSON.stringify([
                        address.entityType,
                        address.entityId,
                        effectId
                      ])
                    });
                  };
                  const execution = createDurable<AnyStateMachine>(machine, {
                    executeAction: (action, metadata) => {
                      if (
                        action.type !== 'sendClusterMessage' ||
                        action.action !== sendClusterMessage
                      )
                        unsupported();
                      enqueue(decodeClusterSend(action.args[0]), metadata.id);
                    },
                    waitForEvent: unsupported,
                    enqueueRootEvent: unsupported,
                    sendEvent: unsupported,
                    runLogic: unsupported,
                    startActor: (actor) => {
                      if (!remoteFor(actor)) unsupported();
                    },
                    runtime: (metadata, effect) => {
                      if (effect.kind !== 'builtin') return {};
                      if (effect.type === '@xstate.spawn') {
                        const remote = remoteFor(effect.actor) ?? unsupported();
                        return {
                          spawnActor: () =>
                            enqueue(remote.start(effect.input), metadata.id)
                        };
                      }
                      if (effect.type === '@xstate.stop') {
                        const remote = remoteFor(effect.actor) ?? unsupported();
                        return {
                          stopActor: () => {
                            if (effect.actor !== completedChild) {
                              enqueue(
                                remote.cancel(effect.actor.getSnapshot()),
                                metadata.id
                              );
                            }
                          }
                        };
                      }
                      return {};
                    },
                    scheduleTimer: () => {},
                    cancelTimer: () => {}
                  });
                  const execute = async (
                    transition: ReturnType<typeof execution.initialTransition>
                  ) => {
                    const [snapshot, effects] = transition;
                    for (const child of Object.values(snapshot.children)) {
                      if (!remoteFor(child)) unsupported();
                    }
                    for (const { descriptor } of effects) {
                      if (
                        !(
                          descriptor.kind === 'action' &&
                          descriptor.type === 'sendClusterMessage'
                        ) &&
                        (descriptor.kind !== 'builtin' ||
                          ![
                            '@xstate.raise',
                            '@xstate.cancel',
                            '@xstate.terminate',
                            '@xstate.spawn',
                            '@xstate.start',
                            '@xstate.stop'
                          ].includes(descriptor.type))
                      )
                        unsupported();
                    }
                    await execution.executeEffects(effects);
                    return snapshot;
                  };
                  let result: ReturnType<typeof execution.initialTransition>;
                  if (command.type === 'start') {
                    result = execution.initialTransition(command.input);
                  } else {
                    let current;
                    if (previous) {
                      const restored = execution.restore(previous.checkpoint);
                      current = await execute(restored);
                    } else {
                      if (!initial)
                        throw new Error('The workflow has not started.');
                      current = await execute(
                        execution.initialTransition(initial.input)
                      );
                    }
                    if (current.status !== 'active')
                      throw new Error('The workflow has ended.');
                    if ('requestId' in command) {
                      if (command.event.type.startsWith('xstate.')) {
                        throw new Error(
                          'Internal events cannot be sent by clients.'
                        );
                      }
                      const child =
                        invocation && current.children[invocation.id];
                      const completion =
                        command.type === 'deliver' &&
                        child &&
                        remoteFor(child)?.completion(
                          command.event,
                          child.getSnapshot()
                        );
                      if (completion && child) {
                        // Use the incarnation of the child in this restored execution.
                        completedChild = child;
                        result = execution.transition(current, {
                          type: 'xstate.done.actor',
                          actorId: child.id,
                          sessionId: child.sessionId,
                          output: completion.output
                        });
                      } else {
                        const { status } = current.check(command.event);
                        if (status === 'rejected' || status === 'unhandled') {
                          throw new Error('The workflow rejected the event.');
                        }
                        result = execution.transition(current, command.event);
                      }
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
                  const snapshot = await execute(result);
                  const checkpoint: WorkflowCheckpoint =
                    execution.checkpoint(snapshot);
                  return { checkpoint, outgoing };
                }
              });

              const { checkpoint, outgoing } = step;
              const revision = checkpoint.nextTransitionIndex;
              const receipts = previous?.receipts ?? { start: revision };
              yield* store
                .commit(
                  type,
                  address.entityId,
                  previous?.checkpoint.nextTransitionIndex,
                  {
                    version,
                    checkpoint,
                    receipts:
                      command.type === 'wake'
                        ? receipts
                        : { ...receipts, [key]: revision }
                  }
                )
                .pipe(Effect.orDie);
              for (const message of outgoing) {
                const entityId = EntityId.make(message.entityId);
                yield* saveClusterRequest({
                  rpc: deliverRpc,
                  tag: deliverRpc._tag,
                  payload: new DurableDelivery({
                    messageId: message.messageId,
                    event: message.event,
                    ...(message.start !== undefined && { start: message.start })
                  }),
                  address: EntityAddress.make({
                    entityType: EntityType.make(message.entityType),
                    entityId,
                    shardId: sharding.getShardId(entityId, message.shardGroup)
                  }),
                  storage,
                  sharding
                }).pipe(Effect.orDie);
              }
              for (const timer of checkpoint.snapshot.timers ?? []) {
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
          Deliver: ({ payload }) =>
            decodeEvent(payload.event).pipe(
              Effect.mapError(errorText),
              Effect.flatMap((event) =>
                apply({
                  type: 'deliver',
                  requestId: payload.messageId,
                  event,
                  start: payload.start
                })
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

  const encodeEvent = Schema.encodeSync(event);
  const encodeInput = Schema.encodeSync(input);
  const target = (
    entityId: string,
    value: EventFromLogic<M>,
    options?: { start: InputFrom<M> }
  ) =>
    decodeClusterSend({
      entityType: type,
      entityId,
      shardGroup,
      event: encodeEvent(value),
      ...(options && { start: encodeInput(options.start) })
    });

  return { toLayer, client, read, target };
}
