import { isLazyActorScope } from './actorScope.ts';
import type {
  AnyActorScope,
  AnyMachineSnapshot,
  EventObject,
  MachineContext,
  Snapshot,
  StateValue
} from './types.ts';

/** Read-only snapshot data available to machine contracts. @experimental */
export interface ContractSnapshot<TContext extends MachineContext> {
  readonly context: Readonly<TContext>;
  readonly value: StateValue;
  readonly status: Snapshot<unknown>['status'];
}

/** Synchronous assertions on a machine's settled snapshots. @experimental */
export type MachineInvariants<TContext extends MachineContext> = Readonly<
  Record<string, (args: { snapshot: ContractSnapshot<TContext> }) => boolean>
>;

/** Synchronous assertions on the microstep that takes a transition. @experimental */
export type TransitionEnsures<
  TContext extends MachineContext,
  TEvent extends EventObject
> = Readonly<
  Record<
    string,
    (args: {
      before: ContractSnapshot<TContext>;
      after: ContractSnapshot<TContext>;
      event: Readonly<TEvent>;
    }) => boolean
  >
>;

/** A named assertion failed during machine evaluation. @experimental */
export class ContractViolationError extends Error {
  constructor(
    public readonly kind: 'invariant' | 'ensures',
    public readonly assertion: string,
    public readonly machineId: string,
    public readonly eventType?: string,
    public readonly sourceId?: string,
    options?: ErrorOptions
  ) {
    super(
      `Machine "${machineId}" violated ${kind} "${assertion}"` +
        (sourceId === undefined ? '' : ` in state "${sourceId}"`) +
        (eventType === undefined ? '.' : ` processing "${eventType}".`),
      options
    );
    this.name = 'ContractViolationError';
  }
}

function assertContracts<T>(
  assertions: Readonly<Record<string, (args: T) => boolean>>,
  args: T,
  kind: ContractViolationError['kind'],
  machineId: string,
  eventType?: string,
  sourceId?: string
): void {
  for (const [name, assertion] of Object.entries(assertions)) {
    let passed: boolean;
    try {
      passed = assertion(args);
    } catch (cause) {
      throw new ContractViolationError(
        kind,
        name,
        machineId,
        eventType,
        sourceId,
        { cause }
      );
    }

    if (passed !== true) {
      throw new ContractViolationError(
        kind,
        name,
        machineId,
        eventType,
        sourceId
      );
    }
  }
}

function readCommittedRegistry(
  actorScope: AnyActorScope,
  read: () => void
): void {
  if (!isLazyActorScope(actorScope)) {
    const system = actorScope.system;
    if (system._withCommittedRegistry) {
      return system._withCommittedRegistry(read);
    }
  }
  read();
}

export function assertMachineInvariants(
  snapshot: AnyMachineSnapshot,
  actorScope: AnyActorScope,
  event?: EventObject
): void {
  const invariants = snapshot.machine.config.invariants;
  if (invariants) {
    readCommittedRegistry(actorScope, () => {
      assertContracts(
        invariants,
        { snapshot },
        'invariant',
        snapshot.machine.id,
        event?.type
      );
    });
  }
}

export function assertTransitionEnsures(
  ensures: TransitionEnsures<MachineContext, EventObject>,
  before: AnyMachineSnapshot,
  after: AnyMachineSnapshot,
  event: EventObject,
  sourceId: string,
  actorScope: AnyActorScope
): void {
  readCommittedRegistry(actorScope, () => {
    assertContracts(
      ensures,
      { before, after, event },
      'ensures',
      before.machine.id,
      event.type,
      sourceId
    );
  });
}
