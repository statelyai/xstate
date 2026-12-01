import { Context, DateTime, Effect, Option, PrimaryKey, Schema } from 'effect';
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

export function saveWakeEffect(
  wake: TimerWake,
  address: EntityAddress.EntityAddress,
  storage: MessageStorage.MessageStorage['Service'],
  sharding: Sharding.Sharding['Service']
) {
  return Effect.flatMap(sharding.getSnowflake, (requestId) =>
    storage.saveRequest(
      new Message.OutgoingRequest({
        envelope: Envelope.makeRequest<typeof wakeRpc>({
          requestId,
          address,
          tag: wakeRpc._tag,
          payload: wake,
          headers: Headers.empty
        }),
        context: Context.empty(),
        lastReceivedReply: Option.none(),
        rpc: wakeRpc,
        respond: () => Effect.void,
        annotations: wakeRpc.annotations
      })
    )
  ).pipe(Effect.asVoid);
}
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
