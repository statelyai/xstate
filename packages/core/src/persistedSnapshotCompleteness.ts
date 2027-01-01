import isDevelopment from '#is-development';
import { upgradeLegacyPersistedSnapshot } from './legacySnapshot.ts';
import {
  InvalidSnapshotError,
  isSnapshotRecord,
  validatePersistedSnapshot,
  validatePersistedStateValue
} from './persistedSnapshotValidation.ts';
import { StateMachine } from './StateMachine.ts';
import type { AnyStateMachine, AnyStateNode } from './types.ts';
import { describeMachine } from './utils.ts';
import { xstateError } from './xstateError.ts';

const persistedFields = [
  'status',
  'value',
  'context',
  'children',
  'timers',
  'historyValue',
  'nextTimerId'
] as const;

const missingPartsByError = new WeakMap<Error, string[]>();

function isLiveSnapshot(snapshot: Record<string, unknown>): boolean {
  return typeof snapshot.matches === 'function';
}

function findMissingStateValue(
  node: AnyStateNode,
  value: unknown,
  path: string[],
  missing: string[]
): void {
  const at = (...keys: string[]) => ['value', ...path, ...keys].join('.');
  if (node.type === 'parallel') {
    for (const region of Object.values(node.states) as AnyStateNode[]) {
      if (region.type === 'history' || region.type === 'join') continue;
      if (isSnapshotRecord(value) && Object.hasOwn(value, region.key)) {
        findMissingStateValue(
          region,
          value[region.key],
          path.concat(region.key),
          missing
        );
      } else {
        missing.push(at(region.key));
      }
    }
    return;
  }
  if (node.type !== 'compound') return;
  const key =
    typeof value === 'string'
      ? value
      : isSnapshotRecord(value)
        ? Object.keys(value)[0]
        : undefined;
  if (key === undefined) {
    missing.push(at());
    return;
  }
  findMissingStateValue(
    node.states[key],
    isSnapshotRecord(value) ? value[key] : undefined,
    path.concat(key),
    missing
  );
}

function findMissingParts(
  machine: AnyStateMachine,
  snapshot: Record<string, unknown>
): string[] {
  const missing: string[] = [];
  if (isLiveSnapshot(snapshot)) return missing;
  for (const field of persistedFields) {
    if (
      snapshot[field] === undefined ||
      // Restoration would replace an unusable history record with an empty one.
      (field === 'historyValue' && !isSnapshotRecord(snapshot[field]))
    ) {
      missing.push(field);
    }
  }
  if (isSnapshotRecord(snapshot.children)) {
    for (const [id, child] of Object.entries(snapshot.children)) {
      if (
        isSnapshotRecord(child) &&
        child.remote !== true &&
        child.snapshot === undefined
      ) {
        missing.push(`children.${id}.snapshot`);
      }
    }
  }
  if (snapshot.value !== undefined) {
    try {
      validatePersistedStateValue(machine, snapshot.value, machine.root, []);
    } catch {
      return missing;
    }
    findMissingStateValue(machine.root, snapshot.value, [], missing);
  }
  return missing;
}

export function findNestedMissingParts(
  machine: AnyStateMachine,
  persisted: Record<string, unknown>
): string[] {
  const snapshot = upgradeLegacyPersistedSnapshot(persisted);
  const version =
    isSnapshotRecord(snapshot.machine) &&
    typeof snapshot.machine.version === 'string'
      ? snapshot.machine.version
      : snapshot.version;
  if (version !== machine.version) return [];
  const missing = findMissingParts(machine, snapshot);
  let childLogics;
  try {
    childLogics = validatePersistedSnapshot(machine, snapshot).childLogics;
  } catch {
    return missing;
  }
  for (const [id, logic] of childLogics) {
    const child = (snapshot.children as Record<string, any>)[id];
    const childSnapshot = child.snapshot;
    if (!(logic instanceof StateMachine) || !isSnapshotRecord(childSnapshot)) {
      continue;
    }
    for (const path of findNestedMissingParts(logic, childSnapshot)) {
      missing.push(`children.${id}.snapshot.${path}`);
    }
  }
  return missing;
}

export function missingPartsError(
  machine: AnyStateMachine,
  paths: string[]
): InvalidSnapshotError {
  const error = new InvalidSnapshotError(
    isDevelopment
      ? `Persisted snapshot for ${describeMachine(machine.id)} is missing ${paths.map((path) => `'${path}'`).join(', ')}.`
      : xstateError(85, ...paths)
  );
  missingPartsByError.set(error, paths);
  return error;
}

export function getMissingParts(error: unknown): string[] | undefined {
  return error instanceof Error ? missingPartsByError.get(error) : undefined;
}

export function assertNoMissingParts(
  machine: AnyStateMachine,
  snapshot: Record<string, unknown>
): void {
  const missing = findMissingParts(machine, snapshot);
  if (missing.length) throw missingPartsError(machine, missing);
}
