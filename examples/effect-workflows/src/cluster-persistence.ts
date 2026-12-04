import type { Duration, Effect } from 'effect';
import type { LogicalTimer } from 'xstate';
import type { createDurable, DurableCheckpoint } from 'xstate/durable';

export type WorkflowCheckpoint = DurableCheckpoint & {
  snapshot: { timers?: readonly LogicalTimer[] };
};

export interface StoredWorkflow {
  machineId: string;
  machineVersion: string | undefined;
  requestId: string;
  checkpoint: WorkflowCheckpoint;
  wake?: { occurrence: number; dueAt: number };
}

export interface WorkflowStore {
  load(entityId: string): Promise<StoredWorkflow | undefined>;
  commit(
    entityId: string,
    expectedRevision: number | undefined,
    next: StoredWorkflow
  ): Promise<void>;
  /** Commit the checkpoint and saveWake in the same SQL transaction. */
  commitWithWake?(
    entityId: string,
    expectedRevision: number | undefined,
    next: StoredWorkflow,
    saveWake: Effect.Effect<void, unknown>
  ): Promise<void>;
}

export interface WorkflowLayerOptions<R> {
  store: WorkflowStore;
  work: (jobId: string) => Effect.Effect<string, unknown, R>;
  clock?: typeof wallClock;
  inspect?: NonNullable<Parameters<typeof createDurable>[2]>['inspect'];
  maxIdleTime?: Duration.Input;
  completionDelay?: number;
  durableTimerThreshold?: number;
}

export class WorkflowRequestError extends Error {}

export function toWallDeadline(
  scheduledAt: number,
  delay: number,
  logicalNow: number
) {
  return Date.now() + Math.max(0, scheduledAt + delay - logicalNow);
}

export function createWorkflowView(
  state: { value: unknown; context: { result: string | null } },
  revision: number
) {
  return {
    state: String(state.value),
    revision,
    result: state.context.result
  };
}

export function migrateCheckpoint(
  checkpoint: WorkflowCheckpoint,
  stateId: string
) {
  const { snapshot } = checkpoint;
  if (!snapshot.timers?.length) return checkpoint;
  const timers = snapshot.timers.map((timer) => {
    const { event } = timer;
    return event.type === 'xstate.after' &&
      'stateId' in event &&
      event.stateId === stateId &&
      'delay' in event &&
      typeof event.delay === 'number'
      ? { ...timer, event: { ...event, delay: 'completion' } }
      : timer;
  });
  return { ...checkpoint, snapshot: { ...snapshot, timers } };
}

const maxNativeTimeout = 2_147_483_647;
export const wallClock = {
  now: Date.now,
  schedule(delay: number, fire: () => void) {
    const deadline = Date.now() + Math.max(0, delay);
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scheduleNext = () => {
      if (cancelled) return;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        fire();
        return;
      }
      timer = setTimeout(scheduleNext, Math.min(remaining, maxNativeTimeout));
    };
    scheduleNext();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }
};
