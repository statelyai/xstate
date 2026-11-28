import type { StandardSchemaV1 } from './schema.types.ts';
import type { EventObject, Snapshot } from './types.ts';

/**
 * Durable machine snapshot fields that a historical snapshot schema describes.
 *
 * @public
 */
export type PersistedMachineSnapshot = {
  status: Snapshot<unknown>['status'];
  output?: unknown;
  error?: unknown;
  value: unknown;
  context: unknown;
  children: Record<string, unknown>;
  historyValue: Record<string, unknown>;
  timers: readonly unknown[];
  _nextActorId?: number;
  nextActorIds?: Record<string, number>;
  nextTimerId?: number;
  nextTimerOccurrence?: number;
  stateInputs?: Record<string, Record<string, unknown>>;
  parallelRegionOutputs?: Record<string, { output?: unknown }>;
  machine?: { id: string; version: string };
  [key: string]: unknown;
};

/**
 * A Standard Schema for a complete persisted machine snapshot.
 *
 * @public
 */
export type MachineSnapshotSchema = StandardSchemaV1<
  unknown,
  PersistedMachineSnapshot
>;

/**
 * A Standard Schema for a complete persisted event object.
 *
 * @public
 */
export type MachineEventSchema = StandardSchemaV1<unknown, EventObject>;

/**
 * Schema-backed capabilities for one machine version.
 *
 * @public
 */
export type MachineVersionDescriptor = {
  id: string;
  version: string;
} & (
  | {
      snapshotSchema: MachineSnapshotSchema;
      eventSchema?: MachineEventSchema;
    }
  | {
      snapshotSchema?: MachineSnapshotSchema;
      eventSchema: MachineEventSchema;
    }
);
