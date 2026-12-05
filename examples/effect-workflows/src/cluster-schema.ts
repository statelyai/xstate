import { DateTime, Effect, Option, PrimaryKey, Schema } from 'effect';
import {
  ClusterSchema,
  DeliverAt,
  Entity,
  type EntityAddress,
  Envelope,
  Message,
  type MessageStorage,
  type Sharding
} from 'effect/cluster';
import { Headers } from 'effect/http';
import { Rpc } from 'effect/rpc';

export const workflowView = Schema.Struct({
  state: Schema.String,
  revision: Schema.Int,
  result: Schema.NullOr(Schema.String)
});
const viewRpc = { success: workflowView, error: Schema.String };
const startRpc = {
  ...viewRpc,
  payload: { requestId: Schema.NonEmptyString }
};

export class TimerWake extends Schema.Class<TimerWake>('TimerWake')({
  occurrence: Schema.Int,
  dueAt: Schema.Number
}) {
  [PrimaryKey.symbol]() {
    return JSON.stringify([this.occurrence, this.dueAt]);
  }

  [DeliverAt.symbol]() {
    return DateTime.makeUnsafe(this.dueAt);
  }
}

export const wakeRpc = Rpc.make('Wake', {
  payload: TimerWake,
  success: Schema.Boolean,
  error: Schema.String
}).annotate(ClusterSchema.Persisted, true);

export function saveClusterRequest<R extends Rpc.Any>({
  rpc,
  tag,
  payload,
  address,
  storage,
  sharding
}: {
  rpc: R;
  tag: Rpc.Tag<R>;
  payload: Rpc.Payload<R>;
  address: EntityAddress.EntityAddress;
  storage: MessageStorage.MessageStorage['Service'];
  sharding: Sharding.Sharding['Service'];
}) {
  return Effect.gen(function* () {
    const requestId = yield* sharding.getSnowflake;
    const context = yield* Effect.context<Rpc.Services<R>>();
    yield* storage.saveRequest(
      new Message.OutgoingRequest({
        envelope: Envelope.makeRequest<R>({
          requestId,
          address,
          tag,
          payload,
          headers: Headers.empty
        }),
        context,
        lastReceivedReply: Option.none(),
        rpc,
        respond: () => Effect.void,
        annotations: rpc.annotations
      })
    );
  });
}

export function saveWakeEffect(
  wake: TimerWake,
  address: EntityAddress.EntityAddress,
  storage: MessageStorage.MessageStorage['Service'],
  sharding: Sharding.Sharding['Service']
) {
  return saveClusterRequest({
    rpc: wakeRpc,
    tag: wakeRpc._tag,
    payload: wake,
    address,
    storage,
    sharding
  }).pipe(Effect.asVoid);
}

export class DurableDelivery extends Schema.Class<DurableDelivery>(
  'DurableDelivery'
)({
  messageId: Schema.NonEmptyString,
  event: Schema.Json,
  start: Schema.optionalKey(Schema.Json)
}) {
  [PrimaryKey.symbol]() {
    return this.messageId;
  }
}

export const deliverRpc = Rpc.make('Deliver', {
  payload: DurableDelivery,
  success: Schema.Int,
  error: Schema.String
}).annotate(ClusterSchema.Persisted, true);

export const changeTimerRpc = Rpc.make('ChangeTimer', {
  ...viewRpc,
  payload: { action: Schema.Literals(['cancel', 'replace']) }
});

export const ClusterWorkflow = Entity.make('XStateExampleWorkflow', [
  Rpc.make('Start', startRpc).annotate(ClusterSchema.Persisted, true),
  Rpc.make('Run', { ...startRpc, primaryKey: ({ requestId }) => requestId })
    .annotate(ClusterSchema.Persisted, true)
    .annotate(ClusterSchema.Uninterruptible, 'client')
    .annotate(ClusterSchema.InterruptOnTermination, true),
  Rpc.make('Get', viewRpc),
  changeTimerRpc,
  wakeRpc
]);
