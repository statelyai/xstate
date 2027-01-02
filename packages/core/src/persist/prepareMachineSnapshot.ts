import isDevelopment from '#is-development';
import { upgradeLegacyPersistedSnapshot } from '../legacySnapshot.ts';
import {
  InvalidSnapshotError,
  isSnapshotRecord,
  validatePersistedSnapshot
} from '../persistedSnapshotValidation.ts';
import { assertNoMissingParts } from '../persistedSnapshotCompleteness.ts';
import { StateMachine } from '../StateMachine.ts';
import type { AnyActorLogic, AnyStateMachine, Snapshot } from '../types.ts';
import { describeMachine } from '../utils.ts';
import { xstateError } from '../xstateError.ts';

type PreparedMachine = ReturnType<typeof prepareMachineSnapshot>;

/** @internal */
export interface CheckpointRestore {
  sessions: ReadonlyMap<string, string>;
  machines: ReadonlyMap<string, PreparedMachine | { error: unknown }>;
}

/** @internal */
export function prepareMachineSnapshot(
  machine: AnyStateMachine,
  snapshot: Snapshot<unknown>,
  migrationInput?: (snapshot: Snapshot<unknown>) => unknown,
  strict?: boolean
) {
  // A reactive Proxy wraps state nodes but bound transitions use raw nodes.
  // Normalize here for both restoreActor and direct callers.
  if (machine instanceof StateMachine) {
    machine = machine._raw();
  }
  // TODO(v7): remove with legacySnapshot.ts.
  snapshot = upgradeLegacyPersistedSnapshot(snapshot);
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new InvalidSnapshotError(
      isDevelopment
        ? `Persisted snapshot for ${describeMachine(machine.id)} must be an object.`
        : xstateError(24, machine.id)
    );
  }
  const snapshotMachine = (snapshot as any).machine;
  // A live machine snapshot carries its producing machine so helpers such as
  // `matches()` can resolve state nodes. That runtime association is not the
  // persisted `{ id, version }` identity written by getPersistedSnapshot().
  const persistedMachine =
    snapshotMachine &&
    typeof snapshotMachine === 'object' &&
    typeof snapshotMachine.transition === 'function' &&
    'root' in snapshotMachine
      ? undefined
      : snapshotMachine;
  const legacyPersistedVersion: string | undefined = (snapshot as any).version;
  const persistedVersion: string | undefined =
    typeof persistedMachine?.version === 'string'
      ? persistedMachine.version
      : legacyPersistedVersion;
  if (
    legacyPersistedVersion !== undefined &&
    persistedMachine?.version !== undefined &&
    persistedMachine.version !== legacyPersistedVersion
  ) {
    throw new Error(
      isDevelopment
        ? `Persisted snapshot version '${legacyPersistedVersion}' conflicts with machine version '${persistedMachine.version}'.`
        : xstateError(34, legacyPersistedVersion, persistedMachine.version)
    );
  }
  if (
    persistedMachine &&
    typeof persistedMachine.id === 'string' &&
    persistedMachine.id !== machine.id
  ) {
    throw new Error(
      isDevelopment
        ? `Machine ID mismatch: persisted snapshot was created by machine '${persistedMachine.id}', but machine '${machine.id}' was provided.`
        : xstateError(35, persistedMachine.id, machine.id)
    );
  }
  const migrated = persistedVersion !== machine.version;
  if (migrated) {
    const migrate = (machine.config as any).migrate;
    if (typeof migrate !== 'function') {
      throw new Error(
        isDevelopment
          ? `Persisted snapshot version '${persistedVersion}' does not match machine version '${machine.version}' for machine '${machine.id}'. Provide a \`migrate(persistedSnapshot, fromVersion)\` function in the machine config to migrate old snapshots.`
          : xstateError(36, persistedVersion, machine.version)
      );
    }
    snapshot = migrate(
      migrationInput ? migrationInput(snapshot) : snapshot,
      persistedVersion
    );
  }

  if (strict && isSnapshotRecord(snapshot)) {
    assertNoMissingParts(machine, snapshot);
  }
  const validated = validatePersistedSnapshot(machine, snapshot);
  const snapshotChildren = (snapshot as any).children as Record<
    string,
    {
      src?: string | AnyActorLogic;
      snapshot?: Snapshot<unknown>;
      address?: string;
      remote?: boolean;
      incarnation?: string;
      invoked?: true;
      syncSnapshot?: boolean;
      relayRejections?: true;
      registryKey?: string;
    }
  >;

  return { machine, snapshot, snapshotChildren, migrated, ...validated };
}
