import type {
  ActorLogic,
  AnyTransitionDefinition,
  EventObject,
  InputFrom,
  Snapshot,
  SnapshotFrom
} from 'xstate';
import { restoreActor } from 'xstate/persist';
import { XSTATE_INIT, XSTATE_STOP } from './constants.ts';
import { createActor, isMachineSnapshot, transition } from 'xstate';
import { SimulatedClock } from 'xstate';
import type { InspectionEvent } from 'xstate';
import {
  createTestCoverage,
  declarePropertyEventCase,
  initialTransitionWithDetails,
  transitionWithDetails,
  declarePropertyFrontier,
  finalizeTestCoverage,
  getPropertyConfigurationId,
  parsePropertyEventCaseId,
  incrementCoverage,
  recordPropertyEventCase,
  recordPropertyLabel,
  recordPropertyTemporal,
  recordPropertySnapshot,
  recordPropertyTransitions,
  getPropertyTransitionIds,
  resetPropertyTransitionPairs,
  type MutableTestCoverage,
  type TestCoverage,
  type TestCoverageDimension,
  type TestStoppedBecause,
  type TestExplorationBounds,
  type TestExplorationFrontier,
  type TestExplorationSeed,
  type TestExplorationSwarm,
  type TestExplorationTarget
} from './coverage.ts';
import {
  assertTestWeight,
  isEventDescriptorObject,
  normalizeEventDescriptors,
  type AnyTestEventDescriptor
} from './eventDescriptors.ts';
import { getShortestPaths } from 'xstate/graph';
import {
  createOutcomeStub,
  PropertyOutcomeRegistry,
  provideActors,
  releaseActiveOutcomeRegistry,
  setActiveOutcomeRegistry
} from './outcomes.ts';
import { formatTestStatistics } from './report.ts';
import { implicitInputTypes, SutReceiver } from './receive.ts';
import { hostSetImmediate, hostSetTimeout } from './hostTimers.ts';
import { createSeededRng, fnv1a, getAllOwnEvents } from './utils.ts';
import type { StatePath } from 'xstate/graph';

export type {
  TestCoverage,
  TestCoverageDimension,
  TestExplorationBounds
} from './coverage.ts';

/** @experimental */
export interface PropertyGeneratorKind {
  readonly target: unknown;
  readonly generator: unknown;
}

/** @experimental */
type PropertyGenerator<TKind extends PropertyGeneratorKind, TValue> = (TKind & {
  readonly target: TValue;
})['generator'];

/** @experimental */
export interface TestReplayMetadata {
  readonly engine: string;
  readonly engineVersion?: string;
  readonly seed?: number;
  readonly path?: string;
  readonly replayPath?: string;
  /** How many times the engine shrank the counterexample, when it reports it. */
  readonly numShrinks?: number;
  readonly data?: unknown;
}

/**
 * `'pure'` steps the machine through the pure `transition()` path: no effect
 * runs, no invoked or spawned actor starts, no delayed transition fires.
 * `'executed'` drives a real actor on a {@link SimulatedClock} instead, so
 * invoked/spawned actors run and `after` transitions are reachable through
 * generated `advance` commands.
 * @experimental
 */
export type TestMode = 'pure' | 'executed';

/**
 * A resolved actor outcome queued for a stubbed invoke source.
 *
 * @experimental
 */
export type TestActorOutcome =
  | { readonly ok: true; readonly output: unknown }
  | { readonly ok: false; readonly error: unknown };

/**
 * An actor outcome observed during an executed-mode run, keyed by invoke
 * source and by how many actors of that source had already resolved.
 * Recorded into replay fixtures so a failure can be replayed against stubbed
 * actors instead of the real ones.
 * @experimental
 */
export interface TestOutcomeRecord {
  readonly src: string;
  readonly occurrence: number;
  readonly outcome: TestActorOutcome;
}

/**
 * How the SUT handles an event the model would not accept: see
 * `offModel` on an event descriptor.
 * @experimental
 */
export type TestOffModelPolicy = 'ignored' | 'rejected' | 'unsendable';

/** @experimental */
export type TestCommand<TEvent extends EventObject = EventObject> =
  | {
      readonly type: 'event';
      readonly event: TEvent;
      readonly phase: 'prefix' | 'generated';
      readonly origin: 'frontier' | 'generator' | 'clock' | 'receive';
      readonly caseId?: string;
      /**
       * Set when the model did not accept the event (no transition handled it):
       * the step checks that the SUT ignores (or, for `'rejected'`,
       * refuses) it too.
       */
      readonly offModel?: TestOffModelPolicy;
      /**
       * Set on the events of a concurrent round (see `concurrency`): events
       * with the same number were sent together, and are listed in the order
       * that explained the SUT's replies and observation.
       */
      readonly round?: number;
      /**
       * For round events, the position in which the event was sent. Replay
       * sends a round's events in this order.
       */
      readonly sent?: number;
    }
  | {
      readonly type: 'advance';
      readonly milliseconds: number;
      readonly deliveredEvents: readonly TEvent[];
    }
  | { readonly type: 'checkpoint'; readonly label?: string }
  | {
      /** Queues the next resolution of a stubbed invoke source. */
      readonly type: 'outcome';
      readonly src: string;
      readonly outcome: TestActorOutcome;
    }
  | { readonly type: 'receive' }
  | {
      readonly type: 'receive';
      readonly reason: 'limit';
      readonly wait?: false;
    }
  | { readonly type: 'stop' };

/**
 * An event the actor system produced on its own during an executed-mode step:
 * an invoked actor's `onDone`/`onError`/`onSnapshot`, a delayed transition, a
 * `sendTo`/`raise`, or a child actor's own transition.
 * @experimental
 */
interface TestActorTimelineEntry<TSnapshot extends Snapshot<unknown>> {
  readonly kind: 'actorEvent';
  readonly index: number;
  /** `'root'` when the tested actor transitioned, `'child'` otherwise. */
  readonly source: 'root' | 'child';
  /** The `id` of the actor that transitioned. */
  readonly actorId: string;
  readonly event: EventObject;
  readonly previousSnapshot: TSnapshot;
  readonly snapshot: TSnapshot;
  readonly effects: readonly unknown[];
  readonly transitionIds: readonly string[];
  /** Never set: reference/SUT comparison happens on the settled step. */
  readonly observation?: undefined;
}

/** @experimental */
interface TestComparedObservation {
  /** The model projection that was compared. */
  readonly model: unknown;
  /** The value observed on the reference oracle or the system under test. */
  readonly observed: unknown;
}

/** @experimental */
export interface TestObservation {
  /**
   * The model projection of the reference oracle when one is configured,
   * otherwise the model projection of the system under test. Prefer the
   * explicit `reference` and `sut` fields, which always report the projection
   * they were compared against.
   */
  readonly model: unknown;
  /** Present when a reference oracle is configured. */
  readonly reference?: TestComparedObservation;
  /** Present when a system under test is configured. */
  readonly sut?: TestComparedObservation;
}

/** @experimental */
export interface TestEventTimelineEntry<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> {
  readonly kind: 'event';
  readonly index: number;
  readonly command: Extract<TestCommand<TEvent>, { type: 'event' }>;
  readonly previousSnapshot: TSnapshot;
  readonly snapshot: TSnapshot;
  readonly effects: readonly unknown[];
  readonly transitionIds: readonly string[];
  readonly activeStateIds: readonly string[];
  readonly observation?: TestObservation;
  /** The SUT send threw or rejected before this step could be checked. */
  readonly sutSendFailed?: true;
  /** An off-model event the SUT refused, as its `offModel: 'rejected'` allows. */
  readonly sutRejected?: true;
  /**
   * Executed mode only: invoked or spawned actors whose asynchronous work was
   * still in flight when the step settled. Their results may land in a later
   * step, so the step is not reproducible from the trace alone.
   */
  readonly pendingActors?: readonly string[];
}

/** @experimental */
export interface TestRuntimeTimelineEntry<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> {
  readonly kind: 'command';
  readonly index: number;
  readonly command: Exclude<TestCommand<TEvent>, { type: 'event' }>;
  readonly previousSnapshot: TSnapshot;
  readonly snapshot: TSnapshot;
  readonly effects: readonly unknown[];
  readonly transitionIds: readonly string[];
  readonly observation?: TestObservation;
  /** See {@link TestEventTimelineEntry.pendingActors}. */
  readonly pendingActors?: readonly string[];
}

/** @experimental */
export type TestTimelineEntry<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> =
  | TestEventTimelineEntry<TSnapshot, TEvent>
  | TestRuntimeTimelineEntry<TSnapshot, TEvent>
  | TestActorTimelineEntry<TSnapshot>;

/** @experimental */
export interface PortableTestTimelineEntry {
  readonly kind: 'event' | 'command';
  readonly command: TestCommand;
}

/** @experimental */
export interface PortableTemporalFailure {
  readonly type: 'eventually' | 'until' | 'always' | 'never' | 'respond';
  readonly id: string;
  readonly description?: string;
  /** Only present for bounded (`eventually`/`until`/`respond`) properties. */
  readonly within?: number;
  readonly atStep: number;
}

/** @experimental */
export interface TestFixture {
  readonly formatVersion: 2;
  readonly machine?: {
    readonly id?: string;
    readonly version?: string;
  };
  readonly start:
    | { readonly type: 'input'; readonly input: unknown }
    | { readonly type: 'snapshot'; readonly snapshot: unknown };
  readonly timeline: readonly PortableTestTimelineEntry[];
  /**
   * The step the recorded run failed at. Absent on fixtures recorded from a
   * passing run, such as the ones an offline property suite is built from.
   */
  readonly failedAt?: number;
  readonly temporalFailure?: PortableTemporalFailure;
  /** Event case ids enabled for the run, when swarm testing was used. */
  readonly swarm?: readonly string[];
  /**
   * The run's seed, passed to `sut.create()` and `reference.create()` as
   * `context.seed`. A replay passes the same value.
   */
  readonly seed?: number;
  /** Executed-mode runs only. See {@link TestOutcomeRecord}. */
  readonly mode?: TestMode;
  /** Actor outcomes observed during an executed-mode run, in resolution order. */
  readonly outcomes?: readonly TestOutcomeRecord[];
  /**
   * Invoke sources the recorded run replaced with outcome stubs, including
   * ones that never resolved. A replay stubs every one of them.
   */
  readonly stubs?: readonly string[];
  /** Input types used to distinguish output-only states during live runs. */
  readonly receiveInputTypes?: readonly string[];
  /** Set when the run's rounds only accepted their send order. See `roundOrder`. */
  readonly roundOrder?: 'sent';
}

interface LegacyPortablePropertyReplayFixture {
  readonly formatVersion: 1;
  readonly machine?: { readonly id?: string; readonly version?: string };
  readonly start:
    | { readonly type: 'input'; readonly input: unknown }
    | { readonly type: 'snapshot'; readonly snapshot: unknown };
  readonly prefixEvents: readonly unknown[];
  readonly events: readonly unknown[];
  readonly failedAt: number;
}

/** @experimental */
export interface TestAdapterResult {
  readonly runs: number;
  readonly exploration: {
    readonly configuredRuns: number | null;
    readonly maximumSequenceLength: number | null;
    readonly engine?: string;
    readonly seed?: number;
    readonly path?: string;
    readonly truncated?: boolean;
    readonly truncationReasons?: readonly string[];
  };
  readonly replay?: TestReplayMetadata;
  readonly error?: unknown;
  /**
   * Engine-specific text appended to the failure message, such as fast-check's
   * report when `verbose` is set.
   */
  readonly report?: string;
}

/** @experimental */
interface PropertyGeneratedCommand {
  readonly type: 'advance' | 'checkpoint' | 'stop' | 'outcome';
  readonly generator: unknown;
  /** Relative generation weight. `1` unless configured otherwise. */
  readonly weight: number;
  /**
   * The invoke source an `'outcome'` command resolves. Always present for
   * `'outcome'` commands and never present for the others.
   */
  readonly src?: string;
}

/** @experimental */
export interface TestAdapterRequest<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> {
  readonly events: readonly {
    readonly type: string;
    readonly caseId: string;
    readonly generator: unknown;
    /** Relative generation weight. `1` unless configured otherwise. */
    readonly weight: number;
  }[];
  readonly commands: readonly PropertyGeneratedCommand[];
  readonly runBudget?: number;
  /**
   * The number of runs already completed by earlier batches of the same
   * campaign. Adapters that derive their seed from a fixed value should offset
   * it by this number so batches explore different sequences.
   */
  readonly runOffset?: number;
  /**
   * The most events a generated round may send at once. Adapters that support
   * it generate rounds and run them with `runner.runRound()`.
   */
  readonly concurrency?: number;
  readonly createEvent: (type: string, payload: unknown) => TEvent;
  readonly createRunner: () => PropertyScenarioRunner<TSnapshot, TEvent>;
}

/** @experimental */
export interface TestAdapter<
  TKind extends PropertyGeneratorKind = PropertyGeneratorKind
> {
  readonly kind?: TKind;
  run<TSnapshot extends Snapshot<unknown>, TEvent extends EventObject>(
    request: TestAdapterRequest<TSnapshot, TEvent>
  ): Promise<TestAdapterResult>;
}

/** @experimental */
export interface TestSutContext<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> extends TestLabelRecorders {
  readonly logic: ActorLogic<TSnapshot, TEvent, unknown>;
  readonly input: unknown;
  readonly snapshot: TSnapshot | undefined;
  /**
   * A 32-bit seed for this run. Different runs get different seeds; shrink
   * attempts of a failing run reuse its seed, and `replayTest()` passes the
   * seed recorded in the fixture. Seed a deterministic simulation runtime with
   * it (its random number generator, scheduler, or clock) so the run's
   * nondeterminism replays with the fixture.
   */
  readonly seed: number;
}

/** @experimental */
export interface TestSut<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> {
  /** Creates a fresh session for one run. Called once per run and shrink attempt. */
  readonly create: (
    context: TestSutContext<TSnapshot, TEvent>
  ) =>
    | TestSutSession<TSnapshot, TEvent>
    | Promise<TestSutSession<TSnapshot, TEvent>>;
  /**
   * Projects the model snapshot onto the shape `read()` returns. Required only
   * when the session reads observations back for comparison.
   */
  readonly projectModel?: (snapshot: TSnapshot) => unknown;
  /** Normalizes the value `read()` returns before comparison. Defaults to identity. */
  readonly projectSut?: (observed: unknown) => unknown;
  /**
   * Tells whether the SUT accepted an event, from what `send` returned (for
   * example `(reply) => reply.ok`). When set, every step also checks the
   * reply: the SUT must accept an event the model has a transition for, and
   * refuse an off-model one. A `send` that throws counts as a refusal.
   */
  readonly accepted?: (result: unknown, event: TEvent) => boolean;
  /** Compares the two projections. Defaults to {@link defaultEquivalent}. */
  readonly equivalent?: (
    model: unknown,
    sut: unknown
  ) => boolean | Promise<boolean>;
  /**
   * Called once when the campaign ends, after every session was disposed.
   * `failure` is the error the campaign throws, if any. Use it to publish
   * artifacts collected for the final counterexample.
   */
  readonly complete?: (result: TestSutCompleteContext) => void | Promise<void>;
}

/**
 * Passed to {@link TestSut.complete}.
 *
 * @experimental
 */
export interface TestSutCompleteContext {
  readonly passed: boolean;
  /** The error the campaign throws. Usually a {@link ModelTestFailureError}. */
  readonly failure?: unknown;
}

/**
 * Passed to {@link TestSutSession.dispose}.
 *
 * @experimental
 */
export interface TestSutDisposeContext {
  /** `false` when the run ended in a failure. */
  readonly passed: boolean;
  /** The failure the run ended in, when an oracle failed. */
  readonly failure?: ModelTestFailureError<any, any>;
}

/**
 * Metadata about the step an event belongs to, passed to `send`.
 *
 * @experimental
 */
export interface TestSutSendContext<TSnapshot = unknown> {
  /** The model snapshot after the event was applied to the model. */
  readonly snapshot: TSnapshot;
  /**
   * The internal generated event case id, when the event came from a
   * generator. Absent for prefix, clock, and replayed events. It is an opaque
   * string; use {@link TestSutSendContext.case} to identify a case.
   */
  readonly caseId?: string;
  /**
   * The user-facing descriptor of the generated event case: the event `type`
   * and the configured case `name` (`'default'` when the event was configured
   * without a `case`). Absent whenever `caseId` is.
   */
  readonly case?: {
    readonly type: string;
    readonly name: string;
  };
  /**
   * Set when the event is sent in a concurrent round (see `concurrency`). The
   * order of the round's events is not known when they are sent, so
   * `snapshot` is then the snapshot this event alone would give from the
   * state before the round.
   */
  readonly round?: {
    readonly index: number;
    readonly size: number;
  };
}

/**
 * One run's connection to the system under test, returned by `TestSut.create()`.
 *
 * @experimental
 */
export interface TestSutSession<
  TSnapshot extends Snapshot<unknown> = Snapshot<unknown>,
  TEvent extends EventObject = EventObject
> {
  /** Performs `event` against the system under test. */
  readonly send: (
    event: TEvent,
    context: TestSutSendContext<TSnapshot>
  ) => unknown;
  /**
   * Reads the current observable state of the system under test. Compared
   * against `projectModel(snapshot)` after every stable step when both are
   * present.
   */
  readonly read?: () => unknown | Promise<unknown>;
  /**
   * Per-state assertions run after every stable step, keyed by state value (or
   * `'#id'`), with `'*'` as the fallthrough. Overrides the top-level `states`
   * option when present.
   */
  readonly states?: TestStateAssertions<TSnapshot, TEvent>;
  /** Waits for the next SUT output that should advance the model. */
  readonly receive?: (context: {
    readonly signal: AbortSignal;
  }) => TEvent | Promise<TEvent>;
  /** Waits for the system under test to become quiescent before each comparison. */
  readonly settle?: () => void | Promise<void>;
  /**
   * Advances the system under test's own clock, returning the events it
   * delivered. In pure mode they are applied to the model before the next
   * comparison. In executed mode the model's own clock decides which delayed
   * transitions fire, so returned events are ignored.
   */
  readonly advance?: (
    milliseconds: number
  ) => readonly TEvent[] | Promise<readonly TEvent[]>;
  /** Handles a `checkpoint` command. */
  readonly checkpoint?: (label?: string) => void | Promise<void>;
  /** Handles a `stop` command. */
  readonly stop?: () => void | Promise<void>;
  /**
   * Checks the system under test after every stable step, after the
   * comparison. Throws to fail the step.
   */
  readonly check?: () => void | Promise<void>;
  /** Tears the session down at the end of the run, whether it passed or failed. */
  readonly dispose?: (context: TestSutDisposeContext) => void | Promise<void>;
}

/** Dotted state-value paths of a machine's `value` type: `'a'`, `'a.b'`. */
type StateValuePaths<TValue> = TValue extends string
  ? TValue
  : TValue extends object
    ? {
        [K in keyof TValue & string]: K | `${K}.${StateValuePaths<TValue[K]>}`;
      }[keyof TValue & string]
    : never;

/**
 * The keys a {@link TestStateAssertions} map suggests: every state-value path
 * of the snapshot's `value`, and `'*'`. Any other string, such as a
 * `'#node.id'`, is accepted too.
 * @experimental
 */
export type TestStateKey<TSnapshot extends Snapshot<unknown>> =
  | '*'
  | `#${string}`
  | (TSnapshot extends { readonly value: infer TValue }
      ? StateValuePaths<TValue>
      : never);

/**
 * One per-state assertion. See {@link TestStateAssertions}.
 *
 * @experimental
 */
export type TestStateAssertion<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject = EventObject
> = (
  snapshot: TSnapshot,
  session: TestSutSession<TSnapshot, TEvent> | undefined
) => void | Promise<void>;

/**
 * Per-state assertions, keyed by state value (`'green'`, `'a.b'`), by state
 * node id (`'#some.id'`), or `'*'` as the fallthrough when nothing else
 * matches. Run after every stable step in both `propertyTest()` and
 * `testPaths()`.
 * @experimental
 */
export type TestStateAssertions<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject = EventObject
> = {
  readonly [TKey in TestStateKey<TSnapshot>]?: TestStateAssertion<
    TSnapshot,
    TEvent
  >;
} & {
  readonly [stateKey: string]:
    | TestStateAssertion<TSnapshot, TEvent>
    | undefined;
};

/** @experimental */
interface TestReferenceContext<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> extends TestSutContext<TSnapshot, TEvent> {}

/**
 * A second implementation of the model's logic, compared with it on every stable step.
 *
 * @experimental
 */
export interface TestReference<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> {
  /** Creates a fresh reference session for one run. */
  readonly create: (
    context: TestReferenceContext<TSnapshot, TEvent>
  ) => TestReferenceSession<TEvent> | Promise<TestReferenceSession<TEvent>>;
  /** Projects the model snapshot onto the shape the reference's `read()` returns. */
  readonly projectModel: (snapshot: TSnapshot) => unknown;
  /** Normalizes the value the reference's `read()` returns. Defaults to identity. */
  readonly projectReference?: (observed: unknown) => unknown;
  readonly equivalent?: (
    model: unknown,
    reference: unknown
  ) => boolean | Promise<boolean>;
}

/** @experimental */
export interface TestReferenceSession<TEvent extends EventObject> {
  readonly transition: (event: TEvent) => void | Promise<void>;
  readonly read: () => unknown | Promise<unknown>;
  readonly stop?: () => void | Promise<void>;
  readonly dispose?: () => void | Promise<void>;
}

type EventType<TEvent extends EventObject> = TEvent['type'] & string;
export type EventForType<
  TEvent extends EventObject,
  TType extends EventType<TEvent>
> = Extract<TEvent, { type: TType }>;
type EventPayload<TEvent extends EventObject> = Omit<TEvent, 'type'>;

/**
 * Records a statistic for the current run.
 *
 * @experimental
 */
interface TestLabelRecorders {
  /**
   * Records `name` (optionally with `value`) for the current run. Labels are
   * aggregated across the campaign into `coverage.labels`.
   */
  readonly label: (name: string, value?: string | number | boolean) => void;
  /** Records `name` when `condition` holds. */
  readonly classify: (condition: boolean, name: string) => void;
  /**
   * Records an observation for targeted search. The campaign keeps the best
   * (highest) observed value and steers later batches towards the prefixes
   * that reached it. See `frontiers: { strategy: 'target' }`.
   */
  readonly target: (observation: number, label?: string) => void;
}

/** @experimental */
export interface TestInvariantContext<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> extends TestLabelRecorders {
  readonly initialSnapshot: TSnapshot;
  readonly previousSnapshot: TSnapshot;
  readonly snapshot: TSnapshot;
  readonly event: TEvent | undefined;
  readonly effects: readonly unknown[];
  readonly step: number;
}

/** @experimental */
export type TestInvariant<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> = (context: TestInvariantContext<TSnapshot, TEvent>) => void | Promise<void>;

/** @experimental */
export interface TestEventDescriptor<
  TGenerator,
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> {
  readonly generate: TGenerator;
  readonly case?: string;
  /**
   * Relative generation weight for this case. Must be a positive, finite
   * number. Defaults to `1`.
   */
  readonly weight?: number;
  readonly when?: (context: {
    readonly snapshot: TSnapshot;
    readonly event: TEvent;
  }) => boolean;
  /**
   * What the SUT does with this event when the model would not accept it
   * (no transition handles it in the current state). Generated events are not filtered by the
   * model, so such a step sends the event anyway and checks the SUT's
   * observation does not change. `'ignored'` (default): the send must succeed.
   * `'rejected'`: the send may also throw or reject. `'unsendable'`: the SUT
   * cannot receive it then (a disabled button), so it is never sent off-model.
   */
  readonly offModel?: TestOffModelPolicy;
  readonly resolve?: never;
}

/** @experimental */
interface TestResolvedEventDescriptor<
  TGenerator,
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
  TGenerated = unknown
> {
  readonly generate: TGenerator;
  readonly case?: string;
  /**
   * Relative generation weight for this case. Must be a positive, finite
   * number. Defaults to `1`.
   */
  readonly weight?: number;
  /**
   * Resolves a shrinkable symbolic value against the current model snapshot.
   * Returning `undefined` makes the case inapplicable.
   */
  // A method, so a descriptor whose `generated` is narrower (such as the one
  // `pick()` returns) is assignable where `generated` is `unknown`.
  resolve(context: {
    readonly snapshot: TSnapshot;
    readonly generated: TGenerated;
  }): EventPayload<TEvent> | undefined;
  readonly when?: (context: {
    readonly snapshot: TSnapshot;
    readonly event: TEvent;
  }) => boolean;
  /**
   * What the SUT does with this event when the model would not accept it
   * (no transition handles it in the current state). Generated events are not filtered by the
   * model, so such a step sends the event anyway and checks the SUT's
   * observation does not change. `'ignored'` (default): the send must succeed.
   * `'rejected'`: the send may also throw or reject. `'unsendable'`: the SUT
   * cannot receive it then (a disabled button), so it is never sent off-model.
   */
  readonly offModel?: TestOffModelPolicy;
}

type PropertyEventGenerator<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
  TKind extends PropertyGeneratorKind
> =
  | PropertyGenerator<TKind, EventPayload<TEvent>>
  | TestEventDescriptor<
      PropertyGenerator<TKind, EventPayload<TEvent>>,
      TSnapshot,
      TEvent
    >
  | TestResolvedEventDescriptor<
      PropertyGenerator<TKind, unknown>,
      TSnapshot,
      TEvent
    >;

/** @experimental */
export type TestEventGenerators<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
  TKind extends PropertyGeneratorKind
> = {
  [TType in EventType<TEvent>]?:
    | PropertyEventGenerator<TSnapshot, EventForType<TEvent, TType>, TKind>
    | readonly PropertyEventGenerator<
        TSnapshot,
        EventForType<TEvent, TType>,
        TKind
      >[];
};

/** @experimental */
type TestTemporalPredicate<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> = (
  context: TestInvariantContext<TSnapshot, TEvent>
) => boolean | Promise<boolean>;

/** @experimental */
export type TestTemporal<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> =
  | {
      readonly type: 'eventually';
      readonly id: string;
      readonly description?: string;
      /**
       * Fails as soon as this many stable steps elapse without the predicate
       * holding. When omitted, the predicate must hold before the run ends.
       */
      readonly within?: number;
      readonly predicate: TestTemporalPredicate<TSnapshot, TEvent>;
    }
  | {
      readonly type: 'until';
      readonly id: string;
      readonly description?: string;
      /**
       * Fails as soon as this many stable steps elapse without `until`
       * holding. When omitted, `until` must hold before the run ends.
       */
      readonly within?: number;
      readonly hold: TestTemporalPredicate<TSnapshot, TEvent>;
      readonly until: TestTemporalPredicate<TSnapshot, TEvent>;
    }
  | {
      /** The predicate must hold on every stable step. */
      readonly type: 'always';
      readonly id: string;
      readonly description?: string;
      readonly predicate: TestTemporalPredicate<TSnapshot, TEvent>;
    }
  | {
      /** The predicate must never hold on any stable step. */
      readonly type: 'never';
      readonly id: string;
      readonly description?: string;
      readonly predicate: TestTemporalPredicate<TSnapshot, TEvent>;
    }
  | {
      /**
       * The predicate must hold on at least one stable step of at least one
       * run. Checked when the campaign ends: a run in which it never holds
       * does not fail.
       */
      readonly type: 'sometimes';
      readonly id: string;
      readonly description?: string;
      readonly predicate: TestTemporalPredicate<TSnapshot, TEvent>;
    }
  | {
      /**
       * Every step on which `trigger` holds must be followed by a step on
       * which `response` holds. The response may hold on the trigger step
       * itself.
       */
      readonly type: 'respond';
      readonly id: string;
      readonly description?: string;
      /**
       * Fails as soon as this many stable steps elapse after a trigger
       * without a response. When omitted, the response must hold before the
       * run ends.
       */
      readonly within?: number;
      readonly trigger: TestTemporalPredicate<TSnapshot, TEvent>;
      readonly response: TestTemporalPredicate<TSnapshot, TEvent>;
    };

/** @experimental */
export interface TestStep<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> extends TestEventTimelineEntry<TSnapshot, TEvent> {
  readonly phase: 'prefix' | 'generated';
  readonly event: TEvent;
}

/** @experimental */
export interface TestTrace<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> {
  readonly start:
    | { readonly type: 'input'; readonly input: unknown }
    | { readonly type: 'snapshot'; readonly snapshot: TSnapshot };
  readonly initialSnapshot: TSnapshot;
  readonly initialEffects: readonly unknown[];
  readonly initialTransitionIds: readonly string[];
  readonly timeline: readonly TestTimelineEntry<TSnapshot, TEvent>[];
  readonly prefixEvents: readonly TEvent[];
  readonly events: readonly TEvent[];
  readonly commands: readonly Exclude<TestCommand<TEvent>, { type: 'event' }>[];
  readonly steps: readonly TestStep<TSnapshot, TEvent>[];
  readonly finalSnapshot: TSnapshot;
  readonly finalObservation?: TestObservation;
  /** Event case ids enabled for the run, when swarm testing was used. */
  readonly swarm?: readonly string[];
  /** The run's seed. See {@link TestSutContext.seed}. */
  readonly seed?: number;
  /** The mode the run was recorded in. */
  readonly mode?: TestMode;
  /** Actor outcomes observed during an executed-mode run, in resolution order. */
  readonly outcomes?: readonly TestOutcomeRecord[];
  /** Input event types used when the live run received SUT outputs. */
  readonly receiveInputTypes?: readonly string[];
  /** Set when the run's rounds only accepted their send order. See `roundOrder`. */
  readonly roundOrder?: 'sent';
}

/**
 * Options that shape how a {@link ModelTestFailureError} message is rendered.
 *
 * @experimental
 */
export interface TestFailureFormatOptions<
  TSnapshot extends Snapshot<unknown> = Snapshot<unknown>
> {
  /**
   * Projects a snapshot onto the value printed in the failure trace. Defaults
   * to `{ value, context }` for machine snapshots, plus `status`, `output`,
   * `error`, and `tags` when they carry information.
   */
  readonly formatSnapshot?: (snapshot: TSnapshot) => unknown;
}

function getCauseMessage(cause: unknown): string | undefined {
  if (cause instanceof Error) {
    return cause.message || cause.name;
  }
  if (typeof cause === 'string') {
    return cause;
  }
  return undefined;
}

/**
 * Builds the full failure message before `Error` captures the stack. The
 * formatted trace is part of the message so reporters that only print
 * `error.stack` still show the counterexample (GH #3435).
 */
function getPropertyFailureMessage<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
>(
  summary: string,
  trace: TestTrace<TSnapshot, TEvent>,
  cause: unknown,
  replay: TestReplayMetadata | undefined,
  fixture: TestFixture | undefined,
  format: TestFailureFormatOptions<TSnapshot> | undefined,
  extras: TestFailureExtras | undefined
): string {
  const causeMessage = getCauseMessage(cause);
  const lines = [
    causeMessage && !summary.includes(causeMessage)
      ? `${summary}: ${causeMessage}`
      : summary
  ];
  const reproduce = [
    ...(replay?.seed === undefined ? [] : [`seed ${replay.seed}`]),
    ...(replay?.path === undefined ? [] : [`path "${replay.path}"`]),
    ...(replay?.replayPath === undefined
      ? []
      : [`replayPath "${replay.replayPath}"`])
  ];
  if (reproduce.length) {
    lines.push(`Reproduce: ${reproduce.join(', ')}`);
  }
  if (fixture) {
    lines.push('Fixture: failure.fixture (replayTest)');
  }
  if (replay?.numShrinks) {
    lines.push(`Shrunk ${replay.numShrinks} time(s)`);
  }
  lines.push(...(extras?.notes ?? []));
  try {
    lines.push('', formatTestTrace(trace, format));
  } catch {
    // Never mask the failure with a formatting error.
  }
  if (extras?.report) {
    lines.push('', extras.report);
  }
  return lines.join('\n');
}

/**
 * Lines added to a {@link ModelTestFailureError} message after it was built.
 *
 * @experimental
 */
export interface TestFailureExtras {
  /** Printed after the `Reproduce:` and `Fixture:` lines, such as `Saved: …`. */
  readonly notes?: readonly string[];
  /** Printed after the trace, such as fast-check's verbose report. */
  readonly report?: string;
}

/**
 * Thrown by `propertyTest()`, `testPaths()`, and `replayTest()` when an
 * oracle or a SUT send fails. Carries the trace, a portable replay fixture,
 * and the coverage accumulated up to the failure.
 * @experimental
 */
export class ModelTestFailureError<
  TSnapshot extends Snapshot<unknown> = Snapshot<unknown>,
  TEvent extends EventObject = EventObject
> extends Error {
  /**
   * `instanceof` narrows to the default type arguments rather than `any`, so
   * `error.trace` stays typed in a `catch` block.
   */
  public static override [Symbol.hasInstance](
    value: unknown
  ): value is ModelTestFailureError {
    return Function.prototype[Symbol.hasInstance].call(this, value);
  }

  /** The short message, without the formatted trace. */
  public readonly summary: string;

  public constructor(
    summary: string,
    public readonly trace: TestTrace<TSnapshot, TEvent>,
    public readonly cause: unknown,
    public readonly replay?: TestReplayMetadata,
    public readonly fixture?: TestFixture,
    public readonly coverage?: TestCoverage,
    /** How the message renders snapshots. Kept so rethrows render the same. */
    public readonly format?: TestFailureFormatOptions<TSnapshot>,
    /** Extra message lines. Kept so rethrows render the same. */
    public readonly extras?: TestFailureExtras
  ) {
    super(
      getPropertyFailureMessage(
        summary,
        trace,
        cause,
        replay,
        fixture,
        format,
        extras
      ),
      { cause }
    );
    this.name = 'ModelTestFailureError';
    this.summary = summary;
  }
}

/**
 * Thrown when a campaign completes without a counterexample but a
 * campaign-level assertion does not hold: a `sometimes` property that held in
 * no run, or a `reachable` target that no run entered.
 * @experimental
 */
export class TestCampaignError extends Error {
  public override readonly name = 'TestCampaignError';

  public constructor(
    /** One line per assertion that did not hold. */
    public readonly failures: readonly string[],
    public readonly coverage: TestCoverage
  ) {
    super(
      `Campaign assertions failed:\n${failures
        .map((failure) => `  - ${failure}`)
        .join('\n')}`
    );
  }
}

/**
 * One saved failure, as a {@link TestFailureStore} loads it.
 *
 * @experimental
 */
export interface TestStoredFailure {
  readonly fixture: TestFixture;
  /** Where the failure is stored, such as a file path. Used in messages. */
  readonly location?: string;
}

/**
 * Persists failing fixtures and replays them before the next campaign. Both
 * entry points accept one as `failures`; `@xstate/test` provides a
 * file-system implementation.
 * @experimental
 */
export interface TestFailureStore {
  /**
   * The key fixtures are stored under. Defaults to the machine id plus a hash
   * of the configured event cases and oracles.
   */
  readonly key?: string;
  /**
   * `'first'` (the default) replays stored fixtures before the campaign and
   * fails on the first one that still reproduces. `'only'` replays them and
   * skips the campaign. `false` replays nothing.
   */
  readonly replay?: 'first' | 'only' | false;
  /** Loads the fixtures stored under `key`. */
  readonly load: (
    key: string
  ) => readonly TestStoredFailure[] | Promise<readonly TestStoredFailure[]>;
  /**
   * Stores the fixture of a failing campaign. Returns its location, which is
   * added to the failure message as `Saved: <location>`.
   */
  readonly onFailure: (
    fixture: TestFixture,
    key: string,
    failure: ModelTestFailureError<any, any>
  ) => string | void | Promise<string | void>;
  /** Removes a stored fixture that no longer reproduces. */
  readonly remove?: (
    stored: TestStoredFailure,
    key: string
  ) => void | Promise<void>;
}

interface TemporalState<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> {
  definition: TestTemporal<TSnapshot, TEvent>;
  satisfied: boolean;
  /** `respond` only: the step of the oldest trigger still awaiting a response. */
  pendingSince?: number;
}

/**
 * Structural, key-order insensitive deep equality used to compare model
 * projections against reference/SUT observations. Cycle-safe.
 * @experimental
 */
export function defaultEquivalent(left: unknown, right: unknown): boolean {
  return deepEqual(left, right, new Map());
}

function deepEqual(
  left: unknown,
  right: unknown,
  visited: Map<object, Set<object>>
): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (
    typeof left !== 'object' ||
    typeof right !== 'object' ||
    left === null ||
    right === null
  ) {
    // `NaN` is handled by `Object.is`; `0`/`-0` are treated as equal.
    return left === right;
  }
  const seen = visited.get(left);
  if (seen?.has(right)) {
    return true;
  }
  if (seen) {
    seen.add(right);
  } else {
    visited.set(left, new Set([right]));
  }
  if (left instanceof Date || right instanceof Date) {
    return (
      left instanceof Date &&
      right instanceof Date &&
      left.getTime() === right.getTime()
    );
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) {
      return false;
    }
    return (
      left.length === right.length &&
      left.every((value, index) => deepEqual(value, right[index], visited))
    );
  }
  if (left instanceof Map || right instanceof Map) {
    if (!(left instanceof Map) || !(right instanceof Map)) {
      return false;
    }
    if (left.size !== right.size) {
      return false;
    }
    for (const [key, value] of left) {
      if (!right.has(key) || !deepEqual(value, right.get(key), visited)) {
        return false;
      }
    }
    return true;
  }
  if (left instanceof Set || right instanceof Set) {
    if (!(left instanceof Set) || !(right instanceof Set)) {
      return false;
    }
    if (left.size !== right.size) {
      return false;
    }
    for (const value of left) {
      if (!right.has(value)) {
        return false;
      }
    }
    return true;
  }
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }
  return leftKeys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(right, key) &&
      deepEqual(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key],
        visited
      )
  );
}

function assertEventPayload(
  payload: unknown,
  type: string,
  caseId?: string
): asserts payload is object {
  if (
    payload === null ||
    typeof payload !== 'object' ||
    Array.isArray(payload)
  ) {
    const location = caseId
      ? `Property event case ${caseId}`
      : `Property event "${type}"`;
    throw new Error(
      `${location} generated a non-object payload (${
        typeof payload === 'string' ? JSON.stringify(payload) : String(payload)
      }). Event payloads must be plain objects; use a \`resolve\` function to map generated values onto an event payload.`
    );
  }
}

/** Microtask turns awaited per drain round. */
const DRAIN_MICROTASKS = 8;
/** Upper bound on drain rounds awaited before an executed step is settled. */
const MAX_DRAIN_ROUNDS = 40;
/** Model due times one executed `advance` steps a SUT clock through. */
const MAX_ADVANCE_SEGMENTS = 10_000;

/** Consecutive picks `offModelRatio` may skip before it runs one anyway. */
const MAX_OFF_MODEL_RATIO_SKIPS = 16;

/** One generated event of a concurrent round, before it is resolved. */
export interface PropertyRoundItem {
  readonly type: string;
  readonly generated: unknown;
  readonly caseId: string;
}

/** Most events in one concurrent round. */
const MAX_ROUND_EVENTS = 4;
/** Most model states kept for the orders that fit ambiguous rounds. */
const MAX_ROUND_STATES = 64;

/** The SUT's reply to one send: its result, or what it threw. */
type PropertyReply =
  | { readonly threw: false; readonly result: unknown }
  | { readonly threw: true; readonly cause: unknown };

/**
 * What tells two model snapshots apart for round alternatives: everything a
 * later transition can depend on, including history.
 */
function snapshotKey(snapshot: Snapshot<unknown>): unknown {
  const { value, context, status, historyValue } = snapshot as {
    value?: unknown;
    context?: unknown;
    status: string;
    historyValue?: Record<string, readonly { id: string }[]>;
  };
  return {
    value,
    context,
    status,
    history: historyValue
      ? Object.fromEntries(
          Object.entries(historyValue).map(([key, nodes]) => [
            key,
            nodes.map((node) => node.id)
          ])
        )
      : undefined
  };
}

/** Every order of `0..n-1`, identity first. */
function permutations(n: number): number[][] {
  if (n <= 1) return [[0].slice(0, n)];
  const result: number[][] = [];
  for (const rest of permutations(n - 1)) {
    for (let at = rest.length; at >= 0; at--) {
      result.push([...rest.slice(0, at), n - 1, ...rest.slice(at)]);
    }
  }
  return result;
}
/** Consecutive rounds without new inspection events that settle a step. */
const QUIET_DRAIN_ROUNDS = 2;

interface DrainedTransition<TSnapshot extends Snapshot<unknown>> {
  readonly source: 'root' | 'child';
  readonly actorId: string;
  readonly event: EventObject;
  readonly snapshot: TSnapshot;
  readonly effects: readonly unknown[];
  readonly transitionIds: readonly string[];
}

/**
 * A {@link SimulatedClock} that knows when its next timer is due, so an
 * executed step can move a SUT's clock to each model due time before the
 * model's callbacks for that time run.
 */
class DueTrackingClock extends SimulatedClock {
  private readonly dueTimes = new Map<unknown, number>();
  private leadNow: number | undefined;
  /** Timer callbacks run so far; a change means a timer fired. */
  public fired = 0;

  public override now() {
    return this.leadNow ?? super.now();
  }

  /** Reads as `time` (timers start from it) until {@link unlead}. */
  public lead(time: number) {
    this.leadNow = time;
  }

  public unlead() {
    this.leadNow = undefined;
  }

  public override setTimeout(fn: (...args: any[]) => void, timeout: number) {
    const dueAt = this.now() + timeout;
    const id: unknown = super.setTimeout((...args: any[]) => {
      this.dueTimes.delete(id);
      this.fired++;
      fn(...args);
    }, timeout);
    this.dueTimes.set(id, dueAt);
    return id as ReturnType<SimulatedClock['setTimeout']>;
  }

  public override clearTimeout(id: number) {
    this.dueTimes.delete(id);
    super.clearTimeout(id);
  }

  /** Milliseconds until the earliest pending timer, or `undefined`. */
  public nextDueIn(): number | undefined {
    let earliest: number | undefined;
    for (const dueAt of this.dueTimes.values()) {
      if (earliest === undefined || dueAt < earliest) earliest = dueAt;
    }
    return earliest === undefined
      ? undefined
      : Math.max(0, earliest - this.now());
  }
}

/**
 * Drives a real actor on a {@link SimulatedClock} and turns its inspection
 * stream into the same transition details the pure path returns.
 */
class PropertyExecutionEngine<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> {
  public readonly clock = new DueTrackingClock();
  private actor: {
    start: () => void;
    stop: () => void;
    send: (event: TEvent) => void;
    getSnapshot: () => TSnapshot;
  };
  private buffer: InspectionEvent[] = [];
  private rootRef: unknown;
  private readonly srcByActorId = new Map<string, string>();
  private readonly resolvedBySrc = new Map<string, number>();
  /** Outcomes observed this run, in resolution order. */
  public readonly outcomes: TestOutcomeRecord[] = [];

  public constructor(
    logic: ActorLogic<TSnapshot, TEvent, unknown>,
    input: unknown,
    startingSnapshot: TSnapshot | undefined,
    /** Invoke sources replaced by outcome stubs; they wait by design. */
    private readonly stubbedSources: ReadonlySet<string> = new Set()
  ) {
    const inspect = (event: InspectionEvent) => {
      this.buffer.push(event);
    };
    const actor = startingSnapshot
      ? restoreActor(logic as any, startingSnapshot as never, {
          clock: this.clock,
          inspect
        })
      : createActor(logic as any, {
          clock: this.clock,
          input: input as never,
          inspect
        });
    this.rootRef = actor;
    this.actor = actor as unknown as typeof this.actor;
  }

  public start(): void {
    this.actor.start();
  }

  public send(event: TEvent): void {
    this.actor.send(event);
  }

  public advance(milliseconds: number): void {
    this.clock.increment(milliseconds);
  }

  public stop(): void {
    this.actor.stop();
  }

  public getSnapshot(): TSnapshot {
    return this.actor.getSnapshot();
  }

  /**
   * Runs microtasks and macrotasks until the inspection stream stops growing.
   * Rounds alternate between `setImmediate` and a zero `setTimeout`, so work
   * queued on either macrotask queue (a promise actor awaiting
   * `setTimeout(0)`, say) settles within the step that started it. While a
   * child actor has asynchronous work in flight, a step settles only after
   * {@link QUIET_DRAIN_ROUNDS} consecutive rounds without new inspection
   * events; otherwise one quiet round suffices. The actor's own timers are on
   * the simulated clock, so nothing here can fire a delayed transition.
   */
  public async drain(): Promise<void> {
    let quietRounds = 0;
    for (let round = 0; round < MAX_DRAIN_ROUNDS; round++) {
      const seen = this.buffer.length;
      for (let turn = 0; turn < DRAIN_MICROTASKS; turn++) {
        await Promise.resolve();
      }
      await new Promise<void>((resolve) => {
        if (round % 2 === 0 && hostSetImmediate) {
          hostSetImmediate(resolve);
        } else {
          hostSetTimeout(resolve, 0);
        }
      });
      quietRounds = this.buffer.length === seen ? quietRounds + 1 : 0;
      if (
        quietRounds >= QUIET_DRAIN_ROUNDS ||
        (quietRounds > 0 && !this.getPendingActors().length)
      ) {
        return;
      }
    }
  }

  /**
   * Direct children of the tested actor whose asynchronous work (a promise
   * body, for instance) is still in flight. Stubbed invoke sources are left
   * out: they wait for an `outcome` command by design.
   */
  public getPendingActors(): string[] {
    const children =
      (this.actor.getSnapshot() as { children?: Record<string, unknown> })
        .children ?? {};
    const pending: string[] = [];
    for (const [id, child] of Object.entries(children)) {
      const src = this.srcByActorId.get(
        (child as { id?: string } | undefined)?.id ?? id
      );
      if (src !== undefined && this.stubbedSources.has(src)) {
        continue;
      }
      const snapshot = (
        child as { getSnapshot?: () => unknown } | undefined
      )?.getSnapshot?.() as
        | { status?: string; effects?: Record<string, unknown> }
        | undefined;
      if (snapshot?.status !== 'active' || !snapshot.effects) {
        continue;
      }
      const inFlight = Object.entries(snapshot.effects).some(
        ([key, effect]) =>
          key !== 'callback' &&
          (effect as { status?: unknown } | undefined)?.status === 'active'
      );
      if (inFlight) {
        pending.push(id);
      }
    }
    return pending.sort();
  }

  /**
   * The milliseconds until the pending `xstate.after` timer for `event` is
   * due on the simulated clock, or `undefined` when no such timer is
   * scheduled on the tested actor.
   */
  public getAfterTimerRemaining(event: {
    readonly delay?: unknown;
    readonly stateId?: unknown;
  }): number | undefined {
    const timers =
      (
        this.actor.getSnapshot() as {
          timers?: ReadonlyArray<{ readonly event?: EventObject }>;
        }
      ).timers ?? [];
    const timer = timers.find(({ event: timerEvent }) => {
      const afterEvent = timerEvent as
        | { type?: string; delay?: unknown; stateId?: unknown }
        | undefined;
      return (
        afterEvent?.type === 'xstate.after' &&
        afterEvent.delay === event.delay &&
        afterEvent.stateId === event.stateId
      );
    });
    if (timer === undefined) {
      return undefined;
    }
    const system = (
      this.rootRef as {
        system?: {
          getSnapshot?: () => {
            _scheduledTimers?: Record<
              string,
              {
                source: unknown;
                key: {
                  event?: { type?: string; delay?: unknown; stateId?: unknown };
                };
                dueAt: number;
              }
            >;
          };
        };
      }
    ).system;
    const scheduled = Object.values(
      system?.getSnapshot?.()._scheduledTimers ?? {}
    ).find(
      (scheduledTimer) =>
        scheduledTimer.source === this.rootRef &&
        scheduledTimer.key.event?.type === 'xstate.after' &&
        scheduledTimer.key.event.delay === event.delay &&
        scheduledTimer.key.event.stateId === event.stateId
    );
    if (!scheduled) {
      return undefined;
    }
    return Math.max(0, scheduled.dueAt - this.clock.now());
  }

  /**
   * Consumes the buffered inspection events, records root transitions into
   * `coverage`, and returns one {@link DrainedTransition} per transition.
   */
  public consume(
    coverage: MutableTestCoverage
  ): readonly DrainedTransition<TSnapshot>[] {
    const buffered = this.buffer;
    this.buffer = [];
    const drained: DrainedTransition<TSnapshot>[] = [];
    for (const inspected of buffered) {
      if (inspected.type === '@xstate.actor') {
        if (typeof inspected.src === 'string') {
          this.srcByActorId.set(inspected.id, inspected.src);
        }
        continue;
      }
      if (inspected.type !== '@xstate.transition') {
        continue;
      }
      const isRoot = inspected.actorRef === this.rootRef;
      const actorId =
        (inspected.actorRef as { id?: string } | undefined)?.id ?? '(unknown)';
      if (!isRoot) {
        this.recordOutcome(actorId, inspected.snapshot);
      }
      drained.push({
        source: isRoot ? 'root' : 'child',
        actorId,
        event: inspected.event,
        snapshot: inspected.snapshot as TSnapshot,
        effects: inspected.actions,
        // Only the tested actor's own transitions are part of its coverage.
        transitionIds: isRoot
          ? recordPropertyTransitions(
              coverage,
              inspected.event,
              inspected.microsteps
            )
          : []
      });
    }
    return drained;
  }

  private recordOutcome(actorId: string, snapshot: Snapshot<unknown>): void {
    if (snapshot.status !== 'done' && snapshot.status !== 'error') {
      return;
    }
    const src = this.srcByActorId.get(actorId);
    if (src === undefined) {
      return;
    }
    const occurrence = this.resolvedBySrc.get(src) ?? 0;
    this.resolvedBySrc.set(src, occurrence + 1);
    this.outcomes.push({
      src,
      occurrence,
      outcome:
        snapshot.status === 'done'
          ? { ok: true, output: (snapshot as { output?: unknown }).output }
          : { ok: false, error: (snapshot as { error?: unknown }).error }
    });
  }
}

/**
 * Executed-mode wiring handed to a {@link PropertyScenarioRunner}.
 *
 * @experimental
 */
export interface PropertyExecutionConfig {
  readonly mode: TestMode;
  readonly registry: PropertyOutcomeRegistry;
  /** Outcomes pre-loaded before the run starts (replay). */
  readonly seededOutcomes?: readonly TestOutcomeRecord[];
  /**
   * Invoke sources replaced by an outcome stub. Recorded into replay fixtures
   * so a replay stubs the same sources, including ones that never resolved.
   */
  readonly stubbedSources?: readonly string[];
}

/**
 * A single `target()` observation, recorded against the timeline.
 *
 * @experimental
 */
export interface PropertyTargetObservation {
  readonly value: number;
  readonly label?: string;
  /** Number of timeline entries recorded when the observation was made. */
  readonly index: number;
}

/** @experimental */
export class PropertyScenarioRunner<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> {
  private snapshot!: TSnapshot;
  private initialSnapshot!: TSnapshot;
  private initialEffects: readonly unknown[] = [];
  private initialTransitionIds: readonly string[] = [];
  private readonly timeline: TestTimelineEntry<TSnapshot, TEvent>[] = [];
  private readonly temporal: TemporalState<TSnapshot, TEvent>[];
  private stableStep = 0;
  private started = false;
  private finished = false;
  private sutSession: TestSutSession<TSnapshot, TEvent> | undefined;
  private referenceSession: TestReferenceSession<TEvent> | undefined;
  private receiver?: SutReceiver<TEvent>;
  private receiveInputs: ReadonlySet<string> = new Set();
  private derivedInputs: ReadonlySet<string> = new Set();
  private lastObservation: TestObservation | undefined;
  private readonly inconclusiveTemporalIds: string[] = [];
  private generatedCommandCount = 0;
  private readonly labelsSeen = new Set<string>();
  private execution: PropertyExecutionEngine<TSnapshot, TEvent> | undefined;
  private swarmCaseIds: readonly string[] | undefined;
  private swarmEnabled: ReadonlySet<string> | undefined;
  private offModelRatio: number | undefined;
  private generatedEventSteps = 0;
  private offModelEventSteps = 0;
  private ratioSkips = 0;
  private nextRound = 0;
  /**
   * After a round that more than one order explains with different results,
   * the other possible model snapshots, as of the start of `sinceRound`.
   */
  private alternatives: TSnapshot[] = [];
  /** Steps since the alternatives were captured, with what the SUT showed. */
  private sinceRound: {
    event: TEvent;
    policy?: TestOffModelPolicy;
    reply?: PropertyReply;
    observed?: { value: unknown };
  }[] = [];
  /**
   * Coverage of the last step, held back while an ambiguous round leaves
   * alternatives: comparing the step may switch it to another branch.
   */
  private pendingCoverage:
    | { event: TEvent; selected: readonly AnyTransitionDefinition[] }
    | undefined;
  private roundSelection:
    | {
        readonly items: readonly PropertyRoundItem[];
        readonly events: readonly { event: TEvent; caseId: string }[];
      }
    | undefined;
  private targetFunction:
    | ((context: TestInvariantContext<TSnapshot, TEvent>) => number)
    | undefined;
  private readonly targetObservations: PropertyTargetObservation[] = [];
  /** Set for runs the adapter starts while shrinking a counterexample. */
  private shrinkRun = false;
  /** The failure this run ended in, if an oracle failed. */
  private failure: ModelTestFailureError<TSnapshot, TEvent> | undefined;

  /** Records a label for this run. */
  public readonly label = (
    name: string,
    value?: string | number | boolean
  ): void => {
    if (this.shrinkRun) {
      return;
    }
    recordPropertyLabel(this.coverage, name, value, this.labelsSeen);
  };

  /**
   * Marks this run as a shrink attempt: its labels and event cases are left
   * out of the campaign's statistics.
   */
  public markShrinkRun(): void {
    this.shrinkRun = true;
  }

  private recordEventCase(
    caseId: string,
    stage: 'generated' | 'applicable' | 'executed' | 'ignored'
  ): void {
    if (!this.shrinkRun) {
      recordPropertyEventCase(this.coverage, caseId, stage);
    }
  }

  /** Records `name` when `condition` holds. */
  public readonly classify = (condition: boolean, name: string): void => {
    if (condition) {
      this.label(name);
    }
  };

  /** Records an observation for targeted search. */
  public readonly target = (observation: number, label?: string): void => {
    if (typeof observation !== 'number' || Number.isNaN(observation)) {
      throw new Error('target() requires a numeric observation');
    }
    this.targetObservations.push({
      value: observation,
      label,
      index: this.timeline.length
    });
  };

  /**
   * Restricts this run to a subset of the declared event cases. Every other
   * case reports itself as inapplicable, so a run only exercises the enabled
   * ones. See the `swarm` option.
   */
  public setSwarm(caseIds: readonly string[]): void {
    this.swarmCaseIds = caseIds;
    this.swarmEnabled = new Set(caseIds);
  }

  private runSeed = 0;

  /** Sets the seed `sut.create()` and `reference.create()` receive. */
  public setRunSeed(seed: number): void {
    this.runSeed = seed >>> 0;
  }

  public getRunSeed(): number {
    return this.runSeed;
  }

  /** Steers this run toward a share of off-model steps. See `offModelRatio`. */
  public setOffModelRatio(ratio: number): void {
    this.offModelRatio = ratio;
  }

  private roundOrder: 'any' | 'sent' = 'any';

  /** Which orders of a round may explain the SUT. See `roundOrder`. */
  public setRoundOrder(order: 'any' | 'sent'): void {
    this.roundOrder = order;
  }

  /** The orders of a round of `n` events the model considers. */
  private roundOrders(n: number): number[][] {
    return this.roundOrder === 'sent'
      ? [Array.from({ length: n }, (_, index) => index)]
      : permutations(n);
  }

  private formatOptions: TestFailureFormatOptions<TSnapshot> | undefined;

  /** Sets how failure messages render snapshots. See `formatSnapshot`. */
  public setFormatSnapshot(
    formatSnapshot: ((snapshot: TSnapshot) => unknown) | undefined
  ): void {
    this.formatOptions = formatSnapshot ? { formatSnapshot } : undefined;
  }

  /** Evaluates `target` on every stable step. See the `target` option. */
  public setTargetFunction(
    targetFunction: (context: TestInvariantContext<TSnapshot, TEvent>) => number
  ): void {
    this.targetFunction = targetFunction;
  }

  /** Outcomes observed while the executed run was alive. */
  private executionOutcomes: readonly TestOutcomeRecord[] | undefined;

  /** Observations recorded with `target()` during this run. */
  public getTargetObservations(): readonly PropertyTargetObservation[] {
    return this.targetObservations;
  }

  /** `true` when the run completed without a property failure. */
  public isFinished(): boolean {
    return this.finished;
  }

  public constructor(
    private readonly logic: ActorLogic<TSnapshot, TEvent, unknown>,
    private readonly input: unknown,
    private readonly startingSnapshot: TSnapshot | undefined,
    private readonly serializeStartingSnapshot:
      | ((snapshot: TSnapshot) => unknown)
      | undefined,
    private readonly prefixEvents: readonly TEvent[],
    private readonly frontierId: string | undefined,
    private readonly sut: TestSut<TSnapshot, TEvent> | undefined,
    private readonly states: TestStateAssertions<TSnapshot, TEvent> | undefined,
    private readonly reference: TestReference<TSnapshot, TEvent> | undefined,
    private readonly invariant: TestInvariant<TSnapshot, TEvent> | undefined,
    temporal: readonly TestTemporal<TSnapshot, TEvent>[],
    private readonly eventDescriptors: ReadonlyMap<
      string,
      AnyTestEventDescriptor<TSnapshot, TEvent>
    >,
    private readonly coverage: MutableTestCoverage,
    private readonly executionConfig?: PropertyExecutionConfig
  ) {
    this.temporal = temporal.map((definition) => ({
      definition,
      satisfied: false
    }));
  }

  /** Supplies the event directions for automatic receive and fixture replay. */
  public setReceiveInputs(
    inputTypes: readonly string[],
    derivedInputs: ReadonlySet<string> = new Set()
  ): void {
    this.receiveInputs = new Set(inputTypes);
    this.derivedInputs = derivedInputs;
  }

  public async start(receive?: 'live' | 'replay' | 'paths'): Promise<void> {
    resetPropertyTransitionPairs(this.coverage);
    const [initial, effects, selected] = this.startingSnapshot
      ? [this.startingSnapshot, [], []]
      : initialTransitionWithDetails(this.logic, this.input);
    const snapshot = initial as TSnapshot;
    this.initialTransitionIds = recordPropertyTransitions(
      this.coverage,
      { type: XSTATE_INIT },
      selected
    );
    let initialSnapshot = snapshot;
    let initialEffects = effects;
    if (this.executionConfig?.mode === 'executed') {
      // The pure initial transition above is only used to attribute initial
      // transition coverage: the `xstate.init` inspection event
      // carries no microsteps. The snapshot the run proceeds from is the real
      // actor's.
      this.executionConfig.registry.reset();
      this.executionConfig.registry.seed(
        this.executionConfig.seededOutcomes ?? []
      );
      setActiveOutcomeRegistry(this.executionConfig.registry);
      this.execution = new PropertyExecutionEngine(
        this.logic,
        this.input,
        this.startingSnapshot,
        new Set(this.executionConfig.stubbedSources ?? [])
      );
      this.execution.start();
      await this.execution.drain();
      // Initial-transition coverage is already attributed above; the drained
      // entries below cover anything the actor did on its own while starting.
      this.execution.consume(this.coverage);
      initialSnapshot = this.execution.getSnapshot();
      initialEffects = [];
    }
    this.snapshot = initialSnapshot;
    this.initialSnapshot = initialSnapshot;
    this.initialEffects = initialEffects;
    this.started = true;
    this.recordSnapshot(initialSnapshot);
    const context = {
      logic: this.logic,
      input: this.input,
      snapshot: this.startingSnapshot,
      seed: this.runSeed,
      label: this.label,
      classify: this.classify,
      target: this.target
    };
    if (this.reference) {
      this.referenceSession = await this.reference.create(context);
    }
    if (this.sut) {
      this.sutSession = await this.sut.create(context);
    }
    const session = this.sutSession;
    if (receive === 'paths' && session?.receive) {
      throw new Error(
        'SUT receive is supported by propertyTest() and replayTest()'
      );
    }
    if (receive && session?.receive) {
      if (!isMachineSnapshot(this.snapshot)) {
        throw new Error('SUT receive requires an XState machine model');
      }
      this.receiver = new SutReceiver(session.receive.bind(session));
      this.receiver.listen();
    } else if (receive === 'replay') {
      throw new Error('This replay fixture requires a SUT receive hook');
    }
    await this.checkStable(
      undefined,
      initialSnapshot,
      initialSnapshot,
      initialEffects
    );
    for (const event of this.prefixEvents) {
      if (this.receiver && !this.receiveInputs.has(event.type)) {
        await this.receiveOutput(true, { event }, 'prefix');
      } else {
        if (
          this.receiver &&
          (await this.receiveOutput(false, undefined, 'prefix'))
        ) {
          return;
        }
        await this.executeEvent(event, 'prefix', 'frontier', true);
      }
    }
    if (this.frontierId) {
      incrementCoverage(this.coverage.frontiers, this.frontierId);
    }
  }

  public hasSutReceiver(): boolean {
    return this.receiver !== undefined;
  }

  private expectsSutOutput(): boolean {
    const snapshot = this.snapshot;
    if (
      !this.receiver ||
      snapshot.status !== 'active' ||
      !isMachineSnapshot(snapshot)
    ) {
      return false;
    }
    const types = getAllOwnEvents(snapshot)
      .map((event) => event.type)
      .filter((type) => !type.startsWith('xstate.'));
    return (
      types.length > 0 &&
      !types.some(
        (type) =>
          this.receiveInputs.has(type) ||
          (type.endsWith('*') &&
            [...this.receiveInputs].some((input) =>
              input.startsWith(type.slice(0, -1))
            ))
      )
    );
  }

  /** Applies ready outputs and optionally waits in output-only states. */
  public async receiveBeforeInput(waitForOutput = true): Promise<void> {
    if (!this.receiver) return;
    for (let count = 0; count < 100; count++) {
      if (!(await this.receiveOutput(waitForOutput && this.expectsSutOutput())))
        return;
    }
    await this.checkReceiveLimit(waitForOutput);
  }

  /** Checks for unrecorded outputs at the end of an exact replay. */
  public async checkReplayOutputs(): Promise<void> {
    if (this.receiver) {
      await this.receiveOutput(false, { atEnd: true });
    }
  }

  private async checkReceiveLimit(waitForOutput: boolean): Promise<void> {
    if (
      (waitForOutput && this.expectsSutOutput()) ||
      (await this.receiver?.isReady())
    ) {
      this.failReceive(new Error('SUT produced 100 outputs without an input'), {
        type: 'receive',
        reason: 'limit',
        ...(waitForOutput ? {} : { wait: false })
      });
    }
  }

  private failReceive(
    cause: unknown,
    command: Extract<TestCommand<TEvent>, { type: 'receive' }> = {
      type: 'receive'
    }
  ): never {
    this.timeline.push({
      kind: 'command',
      index: this.timeline.length,
      command,
      previousSnapshot: this.snapshot,
      snapshot: this.snapshot,
      effects: [],
      transitionIds: []
    });
    this.fail('SUT receive failed', cause, this.stableStep);
  }

  private async receiveOutput(
    wait: boolean,
    expected?:
      | { readonly event: TEvent; readonly input?: true }
      | { readonly atEnd: true },
    phase: 'prefix' | 'generated' = 'generated'
  ): Promise<boolean> {
    const receiver = this.receiver;
    if (!receiver)
      throw new Error('This replay fixture requires a SUT receive hook');
    receiver.listen();
    const result = await receiver.take(wait);
    if (!result) return false;
    if (result.type === 'error') this.failReceive(result.cause);

    const { event } = result;
    if (!event || typeof event !== 'object' || typeof event.type !== 'string') {
      this.failReceive(
        new Error('SUT receive must return an event object with a string type')
      );
    }
    // Check conformance before checking whether this replay followed its recorded branch.
    if (!isMachineSnapshot(this.snapshot) || !this.snapshot.can(event)) {
      this.timeline.push({
        kind: 'event',
        index: this.timeline.length,
        command: { type: 'event', event, phase, origin: 'receive' },
        previousSnapshot: this.snapshot,
        snapshot: this.snapshot,
        effects: [],
        transitionIds: [],
        activeStateIds: this.getActiveStateIds(this.snapshot)
      });
      this.fail(
        `Unexpected SUT output ${formatEventForTrace(event)}`,
        undefined,
        this.stableStep
      );
    }
    if (expected) {
      if ('atEnd' in expected) {
        throw new ReplayNotReproducedError(this.stableStep, {
          observed: event
        });
      }
      if (expected.input || !defaultEquivalent(expected.event, event)) {
        throw new ReplayNotReproducedError(this.stableStep, {
          expected: expected.event,
          observed: event,
          ...(expected.input ? { beforeInput: true } : {})
        });
      }
    }
    receiver.listen();
    await this.executeEvent(event, phase, 'receive', false);
    return true;
  }

  public canRun(event: TEvent, caseId: string): boolean {
    return this.canRunResolved(event, caseId);
  }

  public canRunGenerated(
    type: string,
    generated: unknown,
    caseId: string
  ): boolean {
    if (
      this.receiver &&
      (this.derivedInputs.has(type) || this.expectsSutOutput())
    ) {
      return false;
    }
    return this.canRunResolved(
      this.resolveGeneratedEvent(type, generated, caseId),
      caseId
    );
  }

  private canRunResolved(event: TEvent | undefined, caseId: string): boolean {
    this.recordEventCase(caseId, 'generated');
    const descriptor = this.eventDescriptors.get(caseId);
    let canRun =
      (this.swarmEnabled?.has(caseId) ?? true) &&
      !!event &&
      this.snapshot.status === 'active' &&
      (descriptor?.when?.({ snapshot: this.snapshot, event }) ?? true);
    if (
      canRun &&
      (descriptor?.offModel === 'unsendable' ||
        this.offModelRatio !== undefined)
    ) {
      const offModel = this.isOffModel(event!);
      if (
        descriptor?.offModel === 'unsendable' &&
        (offModel ||
          // After an ambiguous round, the model may be in another state where
          // the event is off-model; the SUT could not receive it there.
          (this.alternatives.length > 0 &&
            this.possibleStates().some(
              (state) =>
                isMachineSnapshot(state) &&
                this.tryTransition(state, event!) === state
            )))
      ) {
        canRun = false;
      } else if (this.offModelRatio !== undefined) {
        canRun = this.keepForOffModelRatio(offModel);
      }
    }
    if (!canRun) {
      this.coverage.skipped++;
      this.recordEventCase(caseId, 'ignored');
    } else {
      this.recordEventCase(caseId, 'applicable');
    }
    return canRun;
  }

  private sendContext(
    snapshot: TSnapshot,
    caseId: string | undefined,
    round?: { readonly index: number; readonly size: number }
  ): TestSutSendContext<TSnapshot> {
    const parsedCase = caseId ? parsePropertyEventCaseId(caseId) : undefined;
    return {
      snapshot,
      ...(caseId === undefined ? {} : { caseId }),
      ...(parsedCase ? { case: parsedCase } : {}),
      ...(round ? { round } : {})
    } as TestSutSendContext<TSnapshot>;
  }

  /** The model snapshot after `event`, or `undefined` when it throws. */
  private tryTransition(
    snapshot: TSnapshot,
    event: TEvent
  ): TSnapshot | undefined {
    try {
      return (
        transition(
          this.logic as never,
          snapshot as never,
          event as never
        ) as unknown as [TSnapshot]
      )[0];
    } catch {
      return undefined;
    }
  }

  /** The off-model policy of a generated event case. */
  private policyOf(
    caseId: string | undefined,
    recorded?: TestOffModelPolicy
  ): TestOffModelPolicy {
    return (
      recorded ??
      (caseId !== undefined
        ? this.eventDescriptors.get(caseId)?.offModel
        : undefined) ??
      'ignored'
    );
  }

  /**
   * Whether a reply agrees with the model: a throw needs an off-model event
   * (with `'rejected'` or `sut.accepted`), and with `sut.accepted` the reply
   * must accept exactly the on-model events.
   */
  private replyFits(
    offModel: boolean,
    policy: TestOffModelPolicy,
    reply: PropertyReply,
    event: TEvent
  ): boolean {
    const accepted = this.sut?.accepted;
    if (reply.threw) {
      return offModel && (policy === 'rejected' || !!accepted);
    }
    return accepted ? accepted(reply.result, event) !== offModel : true;
  }

  private async sendCapturing(
    event: TEvent,
    context: TestSutSendContext<TSnapshot>
  ): Promise<PropertyReply> {
    try {
      const result: unknown = await this.sutSession?.send(event, context);
      return { threw: false, result };
    } catch (cause) {
      return { threw: true, cause };
    }
  }

  /**
   * The resolved events of a round that can run now. With `'unsendable'`
   * events, an event is dropped when some order of the round would reach it
   * while it is off-model, since the SUT could not receive it then.
   */
  private selectRoundEvents(
    items: readonly PropertyRoundItem[]
  ): { event: TEvent; caseId: string }[] {
    const events: { event: TEvent; caseId: string }[] = [];
    for (const item of items) {
      if (
        this.receiver &&
        (this.derivedInputs.has(item.type) || this.expectsSutOutput())
      ) {
        // SUT outputs arrive through `receive`; they are never sent.
        this.coverage.skipped++;
        continue;
      }
      const event = this.resolveGeneratedEvent(
        item.type,
        item.generated,
        item.caseId
      );
      if (this.canRunResolved(event, item.caseId)) {
        events.push({ event: event!, caseId: item.caseId });
      }
    }
    for (;;) {
      const unsafe = this.unsendableInSomeOrder(events);
      if (unsafe === undefined) return events;
      events.splice(unsafe, 1);
    }
  }

  /** The last `'unsendable'` event that some order reaches off-model. */
  private unsendableInSomeOrder(
    events: readonly { event: TEvent; caseId: string }[]
  ): number | undefined {
    if (events.length < 2 && !this.alternatives.length) return undefined;
    let unsafe: number | undefined;
    const starts = this.possibleStates();
    for (const order of this.roundOrders(events.length)) {
      for (const start of starts) {
        let snapshot: TSnapshot | undefined = start;
        for (const index of order) {
          const next: TSnapshot | undefined = this.tryTransition(
            snapshot,
            events[index].event
          );
          if (!next) break;
          if (
            isMachineSnapshot(snapshot) &&
            next === snapshot &&
            this.eventDescriptors.get(events[index].caseId)?.offModel ===
              'unsendable'
          ) {
            unsafe = Math.max(unsafe ?? -1, index);
          }
          snapshot = next;
        }
      }
    }
    return unsafe;
  }

  /** A round can run when at least one of its events can. */
  public canRunRound(items: readonly PropertyRoundItem[]): boolean {
    const events = this.selectRoundEvents(items);
    this.roundSelection = { items, events };
    return events.length > 0;
  }

  /**
   * Sends a round of generated events at once. Uses the events
   * {@link canRunRound} selected; a round left with one event runs as a
   * normal step.
   */
  public async runRound(items: readonly PropertyRoundItem[]): Promise<void> {
    this.assertStarted();
    const events =
      this.roundSelection?.items === items
        ? this.roundSelection.events
        : this.selectRoundEvents(items);
    this.roundSelection = undefined;
    if (events.length < 2) {
      for (const { event, caseId } of events) await this.run(event, caseId);
      return;
    }
    // A round is one generated command and one stable step.
    this.recordGeneratedCommand();
    for (const { caseId } of events) {
      this.recordEventCase(caseId, 'executed');
    }
    await this.executeRound(events, this.nextRound++);
  }

  /** Replays the events of one recorded round, in the order they were sent. */
  public async replayRound(
    commands: readonly Extract<TestCommand<TEvent>, { type: 'event' }>[]
  ): Promise<void> {
    this.assertStarted();
    const round = commands[0]?.round ?? this.nextRound;
    this.nextRound = Math.max(this.nextRound, round + 1);
    const sent = commands
      .map((command, position) => ({ command, at: command.sent ?? position }))
      .sort((a, b) => a.at - b.at)
      .map(({ command }) => command);
    await this.executeRound(
      sent.map((command) => ({
        event: command.event,
        caseId: command.caseId,
        policy: command.offModel
      })),
      round
    );
  }

  /**
   * Sends `events` (in send order) at once, reads the SUT once, and commits
   * an order of the events that explains the replies and the observation. A
   * round is one stable step: checks run once, after the whole round.
   */
  private async executeRound(
    events: readonly {
      event: TEvent;
      caseId: string | undefined;
      policy?: TestOffModelPolicy;
    }[],
    round: number
  ): Promise<void> {
    if (this.execution) {
      throw new Error("concurrency rounds need mode: 'pure'");
    }
    if (events.length > MAX_ROUND_EVENTS) {
      throw new Error(
        `A concurrency round has at most ${MAX_ROUND_EVENTS} events; this one has ${events.length}`
      );
    }
    const before = this.snapshot;
    const size = events.length;
    // Start every send before awaiting any of them, like concurrent requests.
    const replies = await Promise.all(
      events.map(({ event, caseId }) =>
        this.sendCapturing(
          event,
          this.sendContext(
            this.tryTransition(before, event) ?? before,
            caseId,
            { index: round, size }
          )
        )
      )
    );
    const observed = await this.observeSut();
    // Any state the model could be in explains the round: the current one, or
    // an alternative left by an earlier ambiguous round.
    const starts = [before, ...(await this.currentAlternatives())];
    const results: { start: TSnapshot; order: number[]; end: TSnapshot }[] = [];
    let overflow = false;
    for (const start of starts) {
      for (const result of await this.findRoundOrders(
        events,
        replies,
        start,
        observed
      )) {
        const key = snapshotKey(result.end);
        if (results.some(({ end }) => defaultEquivalent(snapshotKey(end), key)))
          continue;
        if (results.length === MAX_ROUND_STATES) {
          overflow = true;
          break;
        }
        results.push({ start, ...result });
      }
      if (overflow) break;
    }
    const [chosen, ...others] = results;
    if (chosen) this.snapshot = chosen.start;
    this.alternatives = [];
    this.sinceRound = [];
    const roundBefore = this.snapshot;
    const order = chosen?.order ?? events.map((_, index) => index);
    // Record the whole round before any check can fail, so a failure's
    // fixture replays every send.
    for (const index of order) {
      const { event, caseId, policy } = events[index];
      const reply = replies[index];
      await this.executeEvent(
        event,
        'generated',
        'generator',
        false,
        false,
        caseId,
        undefined,
        {
          index: round,
          sent: index,
          policy,
          rejected:
            reply.threw ||
            (!!this.sut?.accepted && !this.sut.accepted(reply.result, event))
        }
      );
    }
    const label = `[${events.map(({ event }) => event.type).join(' | ')}]`;
    const details = {
      replies: replies.map((reply) =>
        reply.threw ? { threw: reply.cause } : { result: reply.result }
      ),
      ...(observed ? { observed: observed.value } : {})
    };
    if (overflow) {
      this.fail(
        `Round ${label} is inconclusive: more than ${MAX_ROUND_STATES} model states fit its orders. Compare more of the state in projectModel, or lower concurrency`,
        details,
        this.stableStep
      );
    }
    if (!chosen) {
      this.fail(
        `Round ${label} matches no order of its events: no sequence explains the SUT's replies and observation`,
        details,
        this.stableStep
      );
    }
    this.alternatives = others.map(({ end }) => end);
    const last = this.timeline.at(-1) as TestEventTimelineEntry<
      TSnapshot,
      TEvent
    >;
    const observation = await this.checkStable(
      last.command.event,
      roundBefore,
      this.snapshot,
      last.effects,
      true,
      observed
    );
    (last as { observation?: TestObservation }).observation = observation;
  }

  /**
   * Every order of the round's events that explains the SUT from `start`:
   * stepping the model through it gives the observed state, and each reply
   * agrees with whether the model accepted that event at that point.
   */
  private async findRoundOrders(
    events: readonly {
      event: TEvent;
      caseId: string | undefined;
      policy?: TestOffModelPolicy;
    }[],
    replies: readonly PropertyReply[],
    start: TSnapshot,
    observed: { value: unknown } | undefined
  ): Promise<{ order: number[]; end: TSnapshot }[]> {
    const sut = this.sut;
    const found: { order: number[]; end: TSnapshot }[] = [];
    for (const order of this.roundOrders(events.length)) {
      let snapshot = start;
      let explains = true;
      for (const index of order) {
        const { event, caseId, policy } = events[index];
        const next = this.tryTransition(snapshot, event);
        if (
          !next ||
          !this.replyFits(
            isMachineSnapshot(snapshot) && next === snapshot,
            this.policyOf(caseId, policy),
            replies[index],
            event
          )
        ) {
          explains = false;
          break;
        }
        snapshot = next;
      }
      if (!explains) continue;
      if (observed) {
        const model = sut!.projectModel!(snapshot);
        const matches = sut!.equivalent
          ? await sut!.equivalent(model, observed.value)
          : defaultEquivalent(model, observed.value);
        if (!matches) continue;
      }
      found.push({ order, end: snapshot });
    }
    return found;
  }

  /**
   * Replays `steps` from `start`, checking each recorded reply and
   * observation. Returns the state it ends in, or `undefined` when some step
   * contradicts it.
   */
  private async replaySinceRound(
    start: TSnapshot,
    steps: readonly (typeof this.sinceRound)[number][] = this.sinceRound
  ): Promise<TSnapshot | undefined> {
    const sut = this.sut;
    let snapshot = start;
    for (const step of steps) {
      const next = this.tryTransition(snapshot, step.event);
      if (!next) return undefined;
      if (
        step.reply &&
        !this.replyFits(
          isMachineSnapshot(snapshot) && next === snapshot,
          step.policy ?? 'ignored',
          step.reply,
          step.event
        )
      ) {
        return undefined;
      }
      snapshot = next;
      if (step.observed && sut?.projectModel) {
        const model = sut.projectModel(snapshot);
        const matches = sut.equivalent
          ? await sut.equivalent(model, step.observed.value)
          : defaultEquivalent(model, step.observed.value);
        if (!matches) return undefined;
      }
    }
    return snapshot;
  }

  /**
   * When the last step's observation no longer fits the current model
   * snapshot, switches to an alternative from the last ambiguous round that
   * explains every step since, and rebuilds the last timeline entry from that
   * branch.
   */
  private async promoteAlternative(): Promise<boolean> {
    const steps = this.sinceRound;
    const lastStep = steps.at(-1);
    const entry = this.timeline.at(-1);
    const rebuild =
      !!lastStep &&
      entry?.kind === 'event' &&
      (entry as TestEventTimelineEntry<TSnapshot, TEvent>).command.event ===
        lastStep.event;
    const survivors: { before?: TSnapshot; after: TSnapshot }[] = [];
    for (const alternative of this.alternatives) {
      if (rebuild) {
        const before = await this.replaySinceRound(
          alternative,
          steps.slice(0, -1)
        );
        const after =
          before && (await this.replaySinceRound(before, [lastStep]));
        if (after) survivors.push({ before, after });
      } else {
        const after = await this.replaySinceRound(alternative);
        if (after) survivors.push({ after });
      }
    }
    this.sinceRound = [];
    if (!survivors.length) {
      this.alternatives = [];
      return false;
    }
    const [{ before, after }, ...rest] = survivors;
    this.alternatives = rest.map((survivor) => survivor.after);
    if (rebuild && before) {
      const eventEntry = entry as TestEventTimelineEntry<TSnapshot, TEvent>;
      const event = eventEntry.command.event;
      const [snapshot, effects, selected] = transitionWithDetails(
        this.logic,
        before,
        event
      );
      Object.assign(eventEntry, {
        previousSnapshot: before,
        snapshot,
        effects,
        transitionIds: this.pendingCoverage
          ? getPropertyTransitionIds(this.coverage, selected)
          : recordPropertyTransitions(this.coverage, event, selected),
        activeStateIds: this.getActiveStateIds(snapshot as TSnapshot)
      });
      if (this.pendingCoverage) this.pendingCoverage = { event, selected };
      this.snapshot = snapshot as TSnapshot;
    } else {
      this.snapshot = after;
      if (entry && 'snapshot' in entry) {
        (entry as { snapshot: TSnapshot }).snapshot = after;
      }
    }
    return true;
  }

  /** Records the held-back coverage of the last step, on its final branch. */
  private flushPendingCoverage(): void {
    const pending = this.pendingCoverage;
    if (!pending) return;
    this.pendingCoverage = undefined;
    recordPropertyTransitions(this.coverage, pending.event, pending.selected);
    this.recordSnapshot(this.snapshot);
  }

  /**
   * Every state the model could be in now: the current snapshot, plus each
   * alternative brought up to now by its recorded events and replies. Skips
   * the (asynchronous) observation checks, so it may include extra states,
   * which only makes sendability checks stricter.
   */
  private possibleStates(): TSnapshot[] {
    const states = [this.snapshot];
    for (const alternative of this.alternatives) {
      let snapshot: TSnapshot | undefined = alternative;
      for (const step of this.sinceRound) {
        const next: TSnapshot | undefined = this.tryTransition(
          snapshot,
          step.event
        );
        if (
          !next ||
          (step.reply &&
            !this.replyFits(
              isMachineSnapshot(snapshot) && next === snapshot,
              step.policy ?? 'ignored',
              step.reply,
              step.event
            ))
        ) {
          snapshot = undefined;
          break;
        }
        snapshot = next;
      }
      if (snapshot) states.push(snapshot);
    }
    return states;
  }

  /** The alternatives, brought up to the current step. */
  private async currentAlternatives(): Promise<TSnapshot[]> {
    const current: TSnapshot[] = [];
    for (const alternative of this.alternatives) {
      const state = await this.replaySinceRound(alternative);
      if (state) current.push(state);
    }
    return current;
  }

  /** Reads the SUT's projected observation, when it can be compared. */
  private async observeSut(): Promise<{ value: unknown } | undefined> {
    const sut = this.sut;
    await this.sutSession?.settle?.();
    if (!sut?.projectModel || !this.sutSession?.read) return undefined;
    const raw = await this.sutSession.read();
    return { value: sut.projectSut ? sut.projectSut(raw) : raw };
  }

  /**
   * With `offModelRatio`, skips a pick that moves this run's share of off-model
   * steps away from the ratio: an on-model pick while the share is below it,
   * an off-model pick while the share is at or above it. A skip only means
   * fast-check moves on to its next command. After
   * {@link MAX_OFF_MODEL_RATIO_SKIPS} skips in a row the pick runs anyway, so
   * a state with no events of the wanted kind does not stall the run.
   */
  private keepForOffModelRatio(offModel: boolean): boolean {
    const ratio = this.offModelRatio!;
    const wantOffModel =
      this.offModelEventSteps < ratio * (this.generatedEventSteps + 1);
    if (
      offModel === wantOffModel ||
      this.ratioSkips >= MAX_OFF_MODEL_RATIO_SKIPS
    ) {
      this.ratioSkips = 0;
      return true;
    }
    this.ratioSkips++;
    return false;
  }

  /**
   * Whether the model would not accept `event` now. Only machine snapshots can
   * tell; other logic is treated as accepting every event.
   *
   * This probes with a pure step rather than `snapshot.can(event)`, so
   * transitions are evaluated against the current snapshot (`self` reads
   * work). An unhandled event returns the same snapshot object. A pure step
   * does not run state error handling, so if the probe throws, the event is
   * treated as on-model and the real step handles or surfaces the error.
   */
  private isOffModel(event: TEvent): boolean {
    if (!isMachineSnapshot(this.snapshot)) return false;
    try {
      const [next] = transition(
        this.logic as never,
        this.snapshot as never,
        event as never
      );
      return next === this.snapshot;
    } catch {
      return false;
    }
  }

  private resolveGeneratedEvent(
    type: string,
    generated: unknown,
    caseId: string
  ): TEvent | undefined {
    const descriptor = this.eventDescriptors.get(caseId);
    const payload =
      descriptor && 'resolve' in descriptor && descriptor.resolve
        ? descriptor.resolve({ snapshot: this.snapshot, generated })
        : generated;
    if (payload === undefined) {
      return undefined;
    }
    assertEventPayload(payload, type, caseId);
    return { ...payload, type } as TEvent;
  }

  /** `outcome` commands only apply while the executed actor is running. */
  public canRunOutcome(): boolean {
    return this.canRunCommand(
      !!this.execution && this.snapshot.status === 'active'
    );
  }

  public canRunCommand(applicable: boolean): boolean {
    if (!applicable) {
      this.coverage.skipped++;
    }
    return applicable;
  }

  public async run(event: TEvent, caseId: string): Promise<void> {
    this.assertStarted();
    this.recordGeneratedCommand();
    this.recordEventCase(caseId, 'executed');
    await this.executeEvent(
      event,
      'generated',
      'generator',
      true,
      true,
      caseId
    );
  }

  public async runGenerated(
    type: string,
    generated: unknown,
    caseId: string
  ): Promise<void> {
    const event = this.resolveGeneratedEvent(type, generated, caseId);
    if (!event) {
      throw new Error(
        `Property event case ${caseId} became inapplicable before execution`
      );
    }
    await this.run(event, caseId);
  }

  public async replay(command: TestCommand<TEvent>): Promise<void> {
    this.assertStarted();
    if (command.type === 'event') {
      if (command.origin === 'receive') {
        await this.receiveOutput(true, { event: command.event }, command.phase);
        return;
      }
      if (this.receiver && command.origin !== 'clock') {
        await this.receiveOutput(false, { event: command.event, input: true });
      }
      await this.executeEvent(
        command.event,
        command.phase,
        command.origin,
        command.origin !== 'clock',
        true,
        command.caseId,
        command.offModel
      );
    } else if (command.type === 'advance') {
      if (this.execution) {
        await this.advanceExecuted(command.milliseconds);
        return;
      }
      if (this.receiver) {
        await this.sutSession?.advance?.(command.milliseconds);
      }
      this.coverage.clockAdvances++;
      this.timeline.push({
        kind: 'command',
        index: this.timeline.length,
        command,
        previousSnapshot: this.snapshot,
        snapshot: this.snapshot,
        effects: [],
        transitionIds: []
      });
    } else if (command.type === 'outcome') {
      if (!this.execution) {
        throw new Error(
          `Property replay fixture contains an \`outcome\` command for "${command.src}" but the replay is running in pure mode: the fixture was recorded in executed mode; pass mode: 'executed'`
        );
      }
      await this.outcome(command.src, command.outcome);
    } else if (command.type === 'receive') {
      if ('reason' in command) {
        await this.checkReceiveLimit(command.wait !== false);
      } else {
        await this.receiveOutput(true);
      }
    } else if (command.type === 'checkpoint') {
      await this.checkpoint(command.label);
    } else {
      await this.stop();
    }
  }

  /** Queues the next resolution of the stubbed invoke source `src`. */
  public async outcome(src: string, outcome: TestActorOutcome): Promise<void> {
    this.assertStarted();
    this.recordGeneratedCommand();
    if (!this.execution || !this.executionConfig) {
      throw new Error("Property `outcome` commands require `mode: 'executed'`");
    }
    const previousSnapshot = this.snapshot;
    this.executionConfig.registry.provide(src, outcome);
    await this.execution.drain();
    const drained = this.execution.consume(this.coverage);
    this.snapshot = this.execution.getSnapshot();
    this.recordSnapshot(this.snapshot);
    const entry: TestRuntimeTimelineEntry<TSnapshot, TEvent> = {
      kind: 'command',
      index: this.timeline.length,
      command: { type: 'outcome', src, outcome },
      previousSnapshot,
      snapshot: this.snapshot,
      effects: [],
      transitionIds: []
    };
    this.timeline.push(entry);
    this.markPendingActors(entry);
    this.pushActorEntries(previousSnapshot, drained);
    const observation = await this.checkStable(
      undefined,
      previousSnapshot,
      this.snapshot,
      []
    );
    (entry as { observation?: TestObservation }).observation = observation;
  }

  public async advance(milliseconds: number): Promise<void> {
    this.assertStarted();
    this.recordGeneratedCommand();
    if (this.execution) {
      await this.advanceExecuted(milliseconds);
      return;
    }
    if (!this.sutSession?.advance) {
      // Without a SUT that owns a clock there is nothing to advance: the
      // command still records a runtime entry and a stable step, but delivers
      // no events.
      const advancedFrom = this.snapshot;
      this.coverage.clockAdvances++;
      const pureEntry: TestRuntimeTimelineEntry<TSnapshot, TEvent> = {
        kind: 'command',
        index: this.timeline.length,
        command: { type: 'advance', milliseconds, deliveredEvents: [] },
        previousSnapshot: advancedFrom,
        snapshot: this.snapshot,
        effects: [],
        transitionIds: []
      };
      this.timeline.push(pureEntry);
      const pureObservation = await this.checkStable(
        undefined,
        advancedFrom,
        this.snapshot,
        []
      );
      (pureEntry as { observation?: TestObservation }).observation =
        pureObservation;
      return;
    }
    const previousSnapshot = this.snapshot;
    const events = await this.sutSession.advance(milliseconds);
    const command: Extract<TestCommand<TEvent>, { type: 'advance' }> = {
      type: 'advance',
      milliseconds,
      deliveredEvents: events.slice()
    };
    this.coverage.clockAdvances++;
    this.timeline.push({
      kind: 'command',
      index: this.timeline.length,
      command,
      previousSnapshot,
      snapshot: this.snapshot,
      effects: [],
      transitionIds: []
    });
    for (let index = 0; index < events.length; index++) {
      await this.executeEvent(
        events[index],
        'generated',
        'clock',
        false,
        index === events.length - 1
      );
    }
    if (!events.length) {
      this.lastObservation = await this.compareObservations();
      this.replaceLastObservation(this.lastObservation);
    }
  }

  /**
   * Advances the simulated clock the executed actor runs on, then drains
   * whatever the elapsed delays produced.
   */
  private async advanceExecuted(milliseconds: number): Promise<void> {
    const previousSnapshot = this.snapshot;
    const execution = this.execution!;
    // A SUT that owns a clock (fake timers or a deterministic simulation
    // runtime) moves with the model in segments that end at each model due
    // time, and at every millisecond while a model actor has work in flight
    // (work the SUT's clock may release). In each segment the SUT reaches the
    // segment's end first, with the model clock already reading that time, so
    // a model timer started by work the SUT released is due from the right
    // time; then the model's callbacks for that time run, so a timer they
    // start on a global clock the SUT faked is due at that time plus its
    // delay. The model's own clock decides which delayed transitions fire, so
    // events the SUT returns here are not applied.
    let advanceFailed = false;
    let advanceError: unknown;
    const advanceSut = async (ms: number) => {
      if (advanceFailed || !this.sutSession?.advance) return;
      try {
        await this.sutSession.advance(ms);
      } catch (cause) {
        advanceFailed = true;
        advanceError = cause;
      }
    };
    if (!this.sutSession?.advance) {
      execution.advance(milliseconds);
    } else {
      let remaining = milliseconds;
      let segments = 0;
      do {
        if (segments++ >= MAX_ADVANCE_SEGMENTS) {
          // Forcing the rest into one segment would start model timers from
          // the wrong time; report it instead of comparing out-of-step clocks.
          advanceFailed = true;
          advanceError ??= new Error(
            `Advancing ${milliseconds}ms needed more than ${MAX_ADVANCE_SEGMENTS} clock segments (1ms each while a model actor has work in flight); use shorter advance commands`
          );
          break;
        }
        const due = execution.clock.nextDueIn();
        let step = due === undefined || due > remaining ? remaining : due;
        if (step > 1 && execution.getPendingActors().length) {
          step = 1;
        }
        execution.clock.lead(execution.clock.now() + step);
        try {
          await advanceSut(step);
          await execution.drain();
        } finally {
          execution.clock.unlead();
        }
        // Only a model timer that fired can start more work to settle.
        const firedBefore = execution.clock.fired;
        execution.advance(step);
        remaining -= step;
        if (remaining > 0 && execution.clock.fired !== firedBefore) {
          await execution.drain();
        }
      } while (remaining > 0);
    }
    await this.execution!.drain();
    const drained = this.execution!.consume(this.coverage);
    this.snapshot = this.execution!.getSnapshot();
    this.recordSnapshot(this.snapshot);
    this.coverage.clockAdvances++;
    const entry: TestRuntimeTimelineEntry<TSnapshot, TEvent> = {
      kind: 'command',
      index: this.timeline.length,
      command: { type: 'advance', milliseconds, deliveredEvents: [] },
      previousSnapshot,
      snapshot: this.snapshot,
      effects: [],
      transitionIds: []
    };
    this.timeline.push(entry);
    this.markPendingActors(entry);
    this.pushActorEntries(previousSnapshot, drained);
    if (advanceFailed) {
      this.fail(
        `SUT advance failed after ${milliseconds}ms`,
        advanceError,
        this.stableStep
      );
    }
    const observation = await this.checkStable(
      undefined,
      previousSnapshot,
      this.snapshot,
      []
    );
    (entry as { observation?: TestObservation }).observation = observation;
  }

  public async checkpoint(label?: string): Promise<void> {
    this.assertStarted();
    this.recordGeneratedCommand();
    const entry: TestRuntimeTimelineEntry<TSnapshot, TEvent> = {
      kind: 'command',
      index: this.timeline.length,
      command: { type: 'checkpoint', label },
      previousSnapshot: this.snapshot,
      snapshot: this.snapshot,
      effects: [],
      transitionIds: []
    };
    this.timeline.push(entry);
    await this.sutSession?.checkpoint?.(label);
    this.coverage.checkpoints++;
    const observation = await this.compareObservations();
    this.lastObservation = observation;
    (entry as { observation?: TestObservation }).observation = observation;
  }

  public async stop(): Promise<void> {
    this.assertStarted();
    this.recordGeneratedCommand();
    const previousSnapshot = this.snapshot;
    let snapshot: TSnapshot;
    let effects: readonly unknown[];
    let transitionIds: readonly string[];
    let drained: readonly DrainedTransition<TSnapshot>[] = [];
    if (this.execution) {
      this.execution.stop();
      await this.execution.drain();
      drained = this.execution.consume(this.coverage);
      snapshot = this.execution.getSnapshot();
      effects = [];
      transitionIds = [];
    } else {
      const [pureSnapshot, pureEffects, selected] = transitionWithDetails(
        this.logic,
        previousSnapshot,
        {
          type: XSTATE_STOP
        } as TEvent
      );
      snapshot = pureSnapshot as TSnapshot;
      effects = pureEffects;
      transitionIds = recordPropertyTransitions(
        this.coverage,
        { type: XSTATE_STOP },
        selected
      );
    }
    this.snapshot = snapshot;
    await this.referenceSession?.stop?.();
    await this.sutSession?.stop?.();
    this.coverage.stops++;
    this.coverage.steps++;
    this.coverage.generatedSteps++;
    this.recordSnapshot(snapshot);
    const entry: TestRuntimeTimelineEntry<TSnapshot, TEvent> = {
      kind: 'command',
      index: this.timeline.length,
      command: { type: 'stop' },
      previousSnapshot,
      snapshot,
      effects,
      transitionIds
    };
    this.timeline.push(entry);
    this.markPendingActors(entry);
    this.pushActorEntries(previousSnapshot, drained);
    const observation = await this.checkStable(
      undefined,
      previousSnapshot,
      snapshot,
      effects
    );
    (entry as { observation?: TestObservation }).observation = observation;
  }

  public finish(): void {
    this.assertStarted();
    if (this.finished) {
      return;
    }
    for (const state of this.temporal) {
      if (state.satisfied) {
        continue;
      }
      const definition = state.definition;
      if (definition.type === 'sometimes') {
        // A run in which it never held decides nothing; the campaign checks
        // that some run satisfied it.
        recordPropertyTemporal(this.coverage, definition.id, 'inconclusive');
        continue;
      }
      if (definition.type === 'respond' && state.pendingSince === undefined) {
        recordPropertyTemporal(this.coverage, definition.id, 'satisfied');
        continue;
      }
      if (
        definition.type !== 'eventually' &&
        definition.type !== 'until' &&
        definition.type !== 'respond'
      ) {
        // `always`/`never` are checked on every stable step; reaching the end
        // of the run without a failure means the property held.
        recordPropertyTemporal(this.coverage, definition.id, 'satisfied');
        continue;
      }
      if (definition.within !== undefined) {
        // The run ended before the bound elapsed, so the property is
        // inconclusive rather than violated.
        recordPropertyTemporal(this.coverage, definition.id, 'inconclusive');
        this.inconclusiveTemporalIds.push(definition.id);
        continue;
      }
      this.failTemporal(definition);
    }
    // Only a run that survived every end-of-run temporal check has passed.
    this.finished = true;
  }

  /** Bounded temporal properties that the run ended before deciding. */
  public getInconclusiveTemporalIds(): readonly string[] {
    return this.inconclusiveTemporalIds.slice();
  }

  /** The number of stable steps observed so far. */
  public getStableStep(): number {
    return this.stableStep;
  }

  public async dispose(): Promise<void> {
    const errors: unknown[] = [];
    this.receiver?.stop();
    if (this.execution) {
      // The trace is built after disposal, so the observed outcomes outlive
      // the engine.
      this.executionOutcomes = this.execution.outcomes.slice();
      try {
        this.execution.stop();
      } catch (error) {
        errors.push(error);
      }
      this.execution = undefined;
      if (this.executionConfig) {
        releaseActiveOutcomeRegistry(this.executionConfig.registry);
      }
    }
    const disposeContext: TestSutDisposeContext = {
      passed: this.finished,
      ...(this.failure ? { failure: this.failure } : {})
    };
    for (const dispose of [
      this.sutSession?.dispose,
      this.referenceSession?.dispose
    ]) {
      try {
        await dispose?.(disposeContext);
      } catch (error) {
        errors.push(error);
      }
    }
    this.sutSession = undefined;
    this.referenceSession = undefined;
    if (errors.length) {
      throw new AggregateError(errors, 'Property scenario disposal failed');
    }
  }

  public getSnapshot(): TSnapshot {
    return this.snapshot;
  }

  public getTrace(): TestTrace<TSnapshot, TEvent> {
    const steps = this.timeline
      .filter(
        (entry): entry is TestEventTimelineEntry<TSnapshot, TEvent> =>
          entry.kind === 'event'
      )
      .map(
        (entry): TestStep<TSnapshot, TEvent> => ({
          ...entry,
          phase: entry.command.phase,
          event: entry.command.event
        })
      );
    return {
      start: this.startingSnapshot
        ? { type: 'snapshot', snapshot: this.startingSnapshot }
        : { type: 'input', input: this.input },
      initialSnapshot: this.initialSnapshot,
      initialEffects: this.initialEffects,
      initialTransitionIds: this.initialTransitionIds,
      timeline: this.timeline.slice(),
      prefixEvents: steps
        .filter((step) => step.phase === 'prefix')
        .map((step) => step.event),
      events: steps
        .filter(
          (step) =>
            step.phase === 'generated' && step.command.origin === 'generator'
        )
        .map((step) => step.event),
      commands: this.timeline
        .filter(
          (entry): entry is TestRuntimeTimelineEntry<TSnapshot, TEvent> =>
            entry.kind === 'command'
        )
        .map((entry) => entry.command),
      steps,
      finalSnapshot: this.snapshot,
      finalObservation: this.lastObservation,
      swarm: this.swarmCaseIds,
      seed: this.runSeed,
      ...(this.receiver ? { receiveInputTypes: [...this.receiveInputs] } : {}),
      ...(this.roundOrder === 'sent' ? { roundOrder: 'sent' as const } : {}),
      ...(this.execution || this.executionOutcomes
        ? {
            mode: 'executed' as const,
            outcomes:
              this.execution?.outcomes.slice() ?? this.executionOutcomes!
          }
        : {})
    };
  }

  private async executeEvent(
    event: TEvent,
    phase: 'prefix' | 'generated',
    origin: 'frontier' | 'generator' | 'clock' | 'receive',
    sendToSut: boolean,
    compare = true,
    caseId?: string,
    recordedOffModel?: TestOffModelPolicy,
    round?: {
      readonly index: number;
      readonly sent: number;
      readonly policy?: TestOffModelPolicy;
      readonly rejected: boolean;
    }
  ): Promise<void> {
    // After an ambiguous round, send first and settle which branch the reply
    // fits before committing the step, so the step's transition, trace, and
    // checks all come from that branch.
    let reply: PropertyReply | undefined;
    if (sendToSut && this.alternatives.length && !this.execution) {
      reply = await this.sendCapturing(
        event,
        this.sendContext(
          this.tryTransition(this.snapshot, event) ?? this.snapshot,
          caseId
        )
      );
      const policy = this.policyOf(caseId, recordedOffModel);
      const fits = (state: TSnapshot) =>
        this.replyFits(
          origin === 'generator' &&
            isMachineSnapshot(state) &&
            this.tryTransition(state, event) === state,
          policy,
          reply!,
          event
        );
      if (!fits(this.snapshot)) {
        const candidates = (await this.currentAlternatives()).filter(fits);
        if (candidates.length) {
          [this.snapshot, ...this.alternatives] = candidates as [
            TSnapshot,
            ...TSnapshot[]
          ];
          this.sinceRound = [];
        }
      }
      if (this.alternatives.length) {
        this.sinceRound.push({ event, policy, reply });
      }
    } else if (!round && this.alternatives.length) {
      this.sinceRound.push({ event });
    }
    const previousSnapshot = this.snapshot;
    // Only generated (and replayed generated) events can be off-model: prefix,
    // clock and receive events come from the model or the SUT itself.
    const offModel: TestOffModelPolicy | undefined =
      origin !== 'generator'
        ? undefined
        : round
          ? this.isOffModel(event)
            ? this.policyOf(caseId, round.policy)
            : undefined
          : (recordedOffModel ??
            (this.isOffModel(event) ? this.policyOf(caseId) : undefined));
    let snapshot: TSnapshot;
    let effects: readonly unknown[];
    let transitionIds: readonly string[];
    let drained: readonly DrainedTransition<TSnapshot>[] = [];
    if (this.execution) {
      this.execution.send(event);
      await this.execution.drain();
      drained = this.execution.consume(this.coverage);
      snapshot = this.execution.getSnapshot();
      // The first root transition for this event type is the one the send
      // caused; everything after it is the actor system reacting on its own.
      const primaryIndex = drained.findIndex(
        (entry) => entry.source === 'root' && entry.event.type === event.type
      );
      const primary = primaryIndex === -1 ? undefined : drained[primaryIndex];
      drained = primaryIndex === -1 ? drained : drained.slice(primaryIndex + 1);
      effects = primary?.effects ?? [];
      transitionIds = primary?.transitionIds ?? [];
    } else {
      const [pureSnapshot, pureEffects, selected] = transitionWithDetails(
        this.logic,
        previousSnapshot,
        event
      );
      snapshot = pureSnapshot as TSnapshot;
      effects = pureEffects;
      if (this.alternatives.length && !round) {
        this.pendingCoverage = { event, selected };
        transitionIds = getPropertyTransitionIds(this.coverage, selected);
      } else {
        transitionIds = recordPropertyTransitions(
          this.coverage,
          event,
          selected
        );
      }
    }
    this.snapshot = snapshot;
    if (this.referenceSession) {
      await this.referenceSession.transition(event);
    }
    const entry: TestEventTimelineEntry<TSnapshot, TEvent> = {
      kind: 'event',
      index: this.timeline.length,
      command: {
        type: 'event',
        event,
        phase,
        origin,
        caseId,
        ...(offModel ? { offModel } : {}),
        ...(round ? { round: round.index, sent: round.sent } : {})
      },
      previousSnapshot,
      snapshot,
      effects,
      transitionIds,
      activeStateIds: this.getActiveStateIds(snapshot)
    };
    let sutRejected = round?.rejected ?? false;
    if (sendToSut) {
      reply ??= await this.sendCapturing(
        event,
        this.sendContext(snapshot, caseId)
      );
      if (reply.threw) {
        // With `sut.accepted`, a throw is a refusal, which is right for an
        // off-model event; otherwise only `'rejected'` allows it.
        if (offModel === 'rejected' || (offModel && this.sut?.accepted)) {
          sutRejected = true;
        } else {
          this.timeline.push({ ...entry, sutSendFailed: true });
          this.fail(
            `SUT send failed for ${event.type}${offModel ? ' (off-model)' : ''}`,
            reply.cause,
            this.stableStep
          );
        }
      } else {
        const accepted = this.sut?.accepted?.(reply.result, event);
        if (accepted === false && offModel) sutRejected = true;
        if (accepted !== undefined && accepted === !!offModel) {
          this.timeline.push(entry);
          this.fail(
            accepted
              ? `SUT accepted ${event.type}, but the model has no transition for it (off-model)`
              : `SUT refused ${event.type}, but the model accepts it`,
            { reply: reply.result },
            this.stableStep
          );
        }
      }
    }
    if (sutRejected) {
      (entry as { sutRejected?: true }).sutRejected = true;
    }
    if (offModel) {
      this.coverage.offModelSteps++;
    }
    if (origin === 'generator') {
      this.generatedEventSteps++;
      if (offModel) this.offModelEventSteps++;
    }
    this.coverage.steps++;
    if (phase === 'prefix') {
      this.coverage.prefixSteps++;
    } else {
      this.coverage.generatedSteps++;
    }
    if (!this.pendingCoverage) this.recordSnapshot(snapshot);
    this.timeline.push(entry);
    this.markPendingActors(entry);
    this.pushActorEntries(previousSnapshot, drained);
    // A round checks once, after all of its events (see executeRound).
    if (round) return;
    const observation = await this.checkStable(
      event,
      previousSnapshot,
      snapshot,
      effects,
      compare
    );
    (entry as { observation?: TestObservation }).observation = observation;
    this.flushPendingCoverage();
  }

  private async checkStable(
    event: TEvent | undefined,
    previousSnapshot: TSnapshot,
    snapshot: TSnapshot,
    effects: readonly unknown[],
    compare = true,
    observed?: { value: unknown }
  ): Promise<TestObservation | undefined> {
    const step = this.stableStep++;
    const observation = compare
      ? await this.compareObservations(observed)
      : undefined;
    this.lastObservation = observation;
    if (this.snapshot !== snapshot) {
      // The comparison switched to another branch of an ambiguous round, and
      // rebuilt the last entry from it.
      const last = this.timeline.at(-1);
      snapshot = this.snapshot;
      if (last?.kind === 'event') {
        previousSnapshot = last.previousSnapshot as TSnapshot;
        effects = last.effects;
      }
    }
    // The branch is settled; record the step before later checks can fail.
    this.flushPendingCoverage();
    await this.checkStateAssertions(snapshot, step);
    if (this.sutSession?.check) {
      try {
        await this.sutSession.check();
      } catch (cause) {
        this.fail(
          `SUT check failed after ${step} step${step === 1 ? '' : 's'}`,
          cause,
          step
        );
      }
    }
    if (this.invariant) {
      this.coverage.invariantChecks++;
      try {
        await this.invariant({
          initialSnapshot: this.initialSnapshot,
          previousSnapshot,
          snapshot,
          event,
          effects,
          step,
          label: this.label,
          classify: this.classify,
          target: this.target
        });
      } catch (cause) {
        this.fail(
          `Property invariant failed after ${step} step${step === 1 ? '' : 's'}`,
          cause,
          step
        );
      }
    }
    if (this.targetFunction) {
      this.target(
        this.targetFunction({
          initialSnapshot: this.initialSnapshot,
          previousSnapshot,
          snapshot,
          event,
          effects,
          step,
          label: this.label,
          classify: this.classify,
          target: this.target
        })
      );
    }
    await this.checkTemporal({
      initialSnapshot: this.initialSnapshot,
      previousSnapshot,
      snapshot,
      event,
      effects,
      step,
      label: this.label,
      classify: this.classify,
      target: this.target
    });
    return observation;
  }

  /**
   * Runs the per-state assertions and any `meta.test` hooks that apply to
   * `snapshot`. Both entry points reach this on every stable step.
   */
  private async checkStateAssertions(
    snapshot: TSnapshot,
    step: number
  ): Promise<void> {
    const states = this.sutSession?.states ?? this.states;
    const session = this.sutSession;
    const failed = (cause: unknown) =>
      this.fail(
        `State assertion failed after ${step} step${step === 1 ? '' : 's'}: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
        cause,
        step
      );
    if (states) {
      const keys = Object.keys(states).filter(
        (stateKey) => stateKey !== '*' && matchesStateKey(snapshot, stateKey)
      );
      if (!keys.length && '*' in states) {
        keys.push('*');
      }
      for (const key of keys) {
        try {
          await states[key]?.(snapshot, session);
        } catch (cause) {
          failed(cause);
        }
      }
    }
    const getMeta = (snapshot as { getMeta?: () => Record<string, unknown> })
      .getMeta;
    if (typeof getMeta !== 'function') {
      return;
    }
    for (const meta of Object.values(getMeta.call(snapshot))) {
      const test = (meta as { test?: unknown } | undefined)?.test;
      if (typeof test !== 'function') {
        continue;
      }
      try {
        await (test as (session: unknown, snapshot: TSnapshot) => unknown)(
          session,
          snapshot
        );
      } catch (cause) {
        failed(cause);
      }
    }
  }

  private async checkTemporal(
    context: TestInvariantContext<TSnapshot, TEvent>
  ): Promise<void> {
    for (const state of this.temporal) {
      if (state.satisfied) {
        continue;
      }
      this.coverage.temporalChecks++;
      const definition = state.definition;
      if (definition.type === 'always') {
        if (!(await definition.predicate(context))) {
          this.failTemporal(definition);
        }
        continue;
      }
      if (definition.type === 'never') {
        if (await definition.predicate(context)) {
          this.failTemporal(definition);
        }
        continue;
      }
      if (definition.type === 'sometimes') {
        if (await definition.predicate(context)) {
          state.satisfied = true;
          recordPropertyTemporal(this.coverage, definition.id, 'satisfied');
        }
        continue;
      }
      if (definition.type === 'respond') {
        let responded: boolean | undefined;
        const response = async () =>
          (responded ??= await definition.response(context));
        if (state.pendingSince !== undefined) {
          if (await response()) {
            state.pendingSince = undefined;
          }
        } else if ((await definition.trigger(context)) && !(await response())) {
          state.pendingSince = context.step;
        }
        if (
          state.pendingSince !== undefined &&
          definition.within !== undefined &&
          context.step - state.pendingSince >= definition.within
        ) {
          this.failTemporal(definition);
        }
        continue;
      }
      if (definition.type === 'eventually') {
        state.satisfied = await definition.predicate(context);
      } else if (await definition.until(context)) {
        state.satisfied = true;
      } else if (!(await definition.hold(context))) {
        this.failTemporal(definition);
      }
      if (state.satisfied) {
        recordPropertyTemporal(this.coverage, definition.id, 'satisfied');
      }
      if (
        !state.satisfied &&
        definition.within !== undefined &&
        context.step >= definition.within
      ) {
        this.failTemporal(definition);
      }
    }
  }

  private failTemporal(
    definition: Exclude<TestTemporal<TSnapshot, TEvent>, { type: 'sometimes' }>
  ): never {
    recordPropertyTemporal(this.coverage, definition.id, 'failed');
    const failure: PortableTemporalFailure = {
      type: definition.type,
      id: definition.id,
      description: definition.description,
      within:
        definition.type === 'eventually' ||
        definition.type === 'until' ||
        definition.type === 'respond'
          ? definition.within
          : undefined,
      atStep: this.stableStep - 1
    };
    this.fail(
      `Temporal property "${definition.id}" failed`,
      failure,
      failure.atStep,
      failure
    );
  }

  private async compareObservations(observed?: {
    value: unknown;
  }): Promise<TestObservation | undefined> {
    // A SUT without both `projectModel` and a session `read()` only executes
    // effects; there is nothing to compare.
    const comparableSut =
      this.sut?.projectModel && this.sutSession?.read ? this.sut : undefined;
    if (!observed) await this.sutSession?.settle?.();
    if (
      (!this.reference && !comparableSut) ||
      (this.receiver &&
        (this.expectsSutOutput() || (await this.receiver.isReady())))
    ) {
      return undefined;
    }
    const referenceRaw = await this.referenceSession?.read();
    const sutRaw = observed ? undefined : await this.sutSession?.read?.();
    // The app can publish an output while an asynchronous read is in flight.
    if (this.receiver && (await this.receiver.isReady())) return undefined;
    const model = this.reference
      ? this.reference.projectModel(this.snapshot)
      : comparableSut!.projectModel!(this.snapshot);
    const reference = this.reference
      ? this.reference.projectReference
        ? this.reference.projectReference(referenceRaw)
        : referenceRaw
      : undefined;
    const sut = comparableSut
      ? observed
        ? observed.value
        : comparableSut.projectSut
          ? comparableSut.projectSut(sutRaw)
          : sutRaw
      : undefined;
    const sutModel = comparableSut
      ? comparableSut.projectModel!(this.snapshot)
      : undefined;
    const observation: TestObservation = {
      model,
      reference: this.reference ? { model, observed: reference } : undefined,
      sut: comparableSut ? { model: sutModel, observed: sut } : undefined
    };
    let referenceMatches = true;
    let sutMatches = true;
    if (this.reference) {
      this.coverage.oracleComparisons++;
      referenceMatches = this.reference.equivalent
        ? await this.reference.equivalent(model, reference)
        : defaultEquivalent(model, reference);
    }
    if (comparableSut) {
      this.coverage.sutComparisons++;
      sutMatches = comparableSut.equivalent
        ? await comparableSut.equivalent(sutModel, sut)
        : defaultEquivalent(sutModel, sut);
    }
    if (comparableSut && this.alternatives.length) {
      const last = this.sinceRound.at(-1);
      if (last) last.observed = { value: sut };
      if (
        !sutMatches &&
        referenceMatches &&
        (await this.promoteAlternative())
      ) {
        return this.compareObservations(observed);
      }
    }
    if (!referenceMatches || !sutMatches) {
      this.lastObservation = observation;
      this.replaceLastObservation(observation);
      this.fail(
        'Property observation diverged',
        {
          model,
          reference: observation.reference,
          sut: observation.sut,
          referenceMatches,
          sutMatches
        },
        this.stableStep
      );
    }
    return observation;
  }

  private replaceLastObservation(observation: TestObservation | undefined) {
    const last = this.timeline.at(-1);
    if (last) {
      (last as { observation?: TestObservation }).observation = observation;
    }
  }

  /**
   * Records, on an executed step's timeline entry, the child actors whose
   * asynchronous work was still in flight when the step settled.
   */
  private markPendingActors(
    entry:
      | TestEventTimelineEntry<TSnapshot, TEvent>
      | TestRuntimeTimelineEntry<TSnapshot, TEvent>
  ): void {
    if (!this.execution) {
      return;
    }
    const pending = this.execution.getPendingActors();
    if (!pending.length) {
      return;
    }
    (entry as { pendingActors?: readonly string[] }).pendingActors = pending;
    this.coverage.pendingActorSteps++;
  }

  /**
   * Executed mode only: the milliseconds until the tested actor's pending
   * `xstate.after` timer for `event` is due, or `undefined` when none is
   * scheduled.
   */
  public getAfterTimerRemaining(event: EventObject): number | undefined {
    return this.execution?.getAfterTimerRemaining(
      event as { delay?: unknown; stateId?: unknown }
    );
  }

  /**
   * Fails the run with `summary`, recording a trace the same way an oracle
   * failure does. Used by drivers that detect the run departed from the
   * sequence they planned. The failure has no replay fixture: replaying a
   * fixture re-sends its commands but cannot repeat the comparison with the
   * planned path, so there is nothing to save or replay.
   */
  public diverge(summary: string, cause?: unknown): never {
    this.assertStarted();
    this.fail(
      summary,
      cause,
      Math.max(0, this.stableStep - 1),
      undefined,
      false
    );
  }

  /**
   * Appends one timeline entry per transition the actor system performed on
   * its own during an executed step: invoked/spawned actor lifecycle events,
   * delayed transitions, and relayed sends.
   */
  private pushActorEntries(
    previousSnapshot: TSnapshot,
    drained: readonly DrainedTransition<TSnapshot>[]
  ): void {
    let previous = previousSnapshot;
    for (const transition of drained) {
      this.timeline.push({
        kind: 'actorEvent',
        index: this.timeline.length,
        source: transition.source,
        actorId: transition.actorId,
        event: transition.event,
        previousSnapshot: previous,
        snapshot: transition.snapshot,
        effects: transition.effects,
        transitionIds: transition.transitionIds
      });
      if (transition.source === 'root') {
        previous = transition.snapshot;
      }
    }
  }

  private recordSnapshot(snapshot: TSnapshot): void {
    recordPropertySnapshot(this.coverage, snapshot);
  }

  private recordGeneratedCommand(): void {
    this.generatedCommandCount++;
    this.coverage.maximumObservedSequenceLength = Math.max(
      this.coverage.maximumObservedSequenceLength,
      this.generatedCommandCount
    );
  }

  private getActiveStateIds(snapshot: TSnapshot): readonly string[] {
    const nodes =
      (
        snapshot as {
          nodes?: readonly { id: string }[];
          _nodes?: readonly { id: string }[];
        }
      ).nodes ?? (snapshot as { _nodes?: readonly { id: string }[] })._nodes;
    return nodes?.map((node) => node.id) ?? [];
  }

  private assertStarted(): void {
    if (!this.started) {
      throw new Error('Property scenario runner has not been started');
    }
  }

  private fail(
    message: string,
    cause: unknown,
    failedAt: number,
    temporalFailure?: PortableTemporalFailure,
    replayable = true
  ): never {
    // A failing step still counts in coverage, on the branch it ended on.
    this.flushPendingCoverage();
    let fixture: TestFixture | undefined;
    try {
      fixture = replayable
        ? this.getReplayFixture(failedAt, temporalFailure)
        : undefined;
    } catch {
      // Never mask the underlying failure with a fixture-construction error.
      fixture = undefined;
    }
    this.failure = new ModelTestFailureError(
      message,
      this.getTrace(),
      cause,
      undefined,
      fixture,
      undefined,
      this.formatOptions
    );
    throw this.failure;
  }

  private getReplayFixture(
    failedAt: number,
    temporalFailure?: PortableTemporalFailure
  ): TestFixture {
    const identity = this.logic as { id?: string; version?: string };
    if (this.startingSnapshot && !this.serializeStartingSnapshot) {
      throw new Error(
        'Property tests starting from a snapshot require serializeSnapshot to create replay fixtures'
      );
    }
    return {
      formatVersion: 2,
      machine:
        identity.id || identity.version
          ? { id: identity.id, version: identity.version }
          : undefined,
      start: this.startingSnapshot
        ? {
            type: 'snapshot',
            snapshot: this.serializeStartingSnapshot!(this.startingSnapshot)
          }
        : { type: 'input', input: this.input },
      timeline: this.timeline
        .filter(
          (
            entry
          ): entry is
            | TestEventTimelineEntry<TSnapshot, TEvent>
            | TestRuntimeTimelineEntry<TSnapshot, TEvent> =>
            entry.kind !== 'actorEvent'
        )
        .map((entry) => ({
          kind: entry.kind,
          command: toPortableValue(entry.command) as TestCommand
        })),
      failedAt,
      temporalFailure,
      ...(this.receiver ? { receiveInputTypes: [...this.receiveInputs] } : {}),
      ...(this.roundOrder === 'sent' ? { roundOrder: 'sent' as const } : {}),
      ...(this.swarmCaseIds ? { swarm: this.swarmCaseIds } : {}),
      seed: this.runSeed,
      ...(this.execution
        ? {
            mode: 'executed' as const,
            outcomes: toPortableValue(
              this.execution.outcomes.slice()
            ) as TestOutcomeRecord[],
            ...(this.executionConfig?.stubbedSources?.length
              ? { stubs: [...this.executionConfig.stubbedSources].sort() }
              : {})
          }
        : {})
    };
  }
}

/**
 * Replaces every `Error` in `value` with `{ "@error": name, message }`, which JSON can carry: `JSON.stringify(new Error('x'))` is `{}`.
 * Fixtures are portable data, so this runs on everything they record;
 * `replayTest()` turns the marked objects back into errors.
 */
function toPortableValue(value: unknown, seen = new Map<object, unknown>()) {
  if (value instanceof Error) {
    return { '@error': value.name, message: value.message };
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(value, copy);
    for (const item of value) {
      copy.push(toPortableValue(item, seen));
    }
    return copy;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    // Class instances (dates, actor refs, ...) keep their own `toJSON`.
    return value;
  }
  const copy: Record<string, unknown> = {};
  seen.set(value, copy);
  for (const [key, nested] of Object.entries(value)) {
    copy[key] = toPortableValue(nested, seen);
  }
  return copy;
}

/** Reverses {@link toPortableValue}'s error encoding. */
function fromPortableValue(value: unknown): unknown {
  if (!value || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(fromPortableValue);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return value;
  }
  const record = value as Record<string, unknown>;
  // TODO(v7): drop `$error`, written by 6.0.0-beta.1 fixtures.
  const errorName = record['@error'] ?? record.$error;
  if (typeof errorName === 'string' && typeof record.message === 'string') {
    const error = new Error(record.message);
    error.name = errorName;
    return error;
  }
  return Object.fromEntries(
    Object.entries(record).map(([key, nested]) => [
      key,
      fromPortableValue(nested)
    ])
  );
}

type SnapshotFromSource<TSource> = SnapshotFrom<TSource>;
type EventFromSource<TSource> =
  TSource extends ActorLogic<any, infer TEvent, any> ? TEvent : never;
type InputFromSource<TSource> = InputFrom<TSource>;

/** @experimental */
interface PropertyFrontierContext<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> {
  readonly frontier: StatePath<TSnapshot, TEvent>;
  readonly index: number;
  readonly id: string;
}

/** @experimental */
interface PropertyFrontierOptions<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> {
  readonly paths: readonly StatePath<TSnapshot, TEvent>[];
  readonly select?: (
    context: PropertyFrontierContext<TSnapshot, TEvent>
  ) => boolean;
  readonly runsPerFrontier?:
    | number
    | ((context: PropertyFrontierContext<TSnapshot, TEvent>) => number);
}

/**
 * A command generator, optionally paired with a relative generation weight. A
 * bare generator is equivalent to `{ generate, weight: 1 }`; a `weight` key is
 * what distinguishes the descriptor form.
 * @experimental
 */
interface PropertyCommandDescriptor<TGenerator> {
  readonly generate: TGenerator;
  /** Positive, finite relative generation weight. Defaults to `1`. */
  readonly weight?: number;
}

/** @experimental */
type PropertyCommandGenerator<TKind extends PropertyGeneratorKind, TValue> =
  | PropertyGenerator<TKind, TValue>
  | PropertyCommandDescriptor<PropertyGenerator<TKind, TValue>>;

/**
 * The options both entry points share: what to send, what to send it to, and
 * what to assert. `testPaths()` adds its own path options; `propertyTest()`
 * adds {@link PropertyOptions}.
 * @experimental
 */
export interface TestOptions<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
  TInput,
  TKind extends PropertyGeneratorKind = PropertyGeneratorKind
> {
  /**
   * `'pure'` (the default) steps the machine through `transition()`, so no
   * effects run. `'executed'` runs a real actor on a `SimulatedClock`:
   * invoked and spawned actors start, `onDone`/`onError`/`onSnapshot` fire,
   * and `after` transitions are reached with generated `advance` commands.
   */
  readonly mode?: TestMode;
  /**
   * Actor logic substituted for the machine's named invoke/spawn sources
   * before the campaign runs, via `machine.provide({ actors })`. Executed
   * mode only.
   */
  readonly actors?: Readonly<Record<string, ActorLogic<any, any, any>>>;
  /**
   * Invoke source names whose actors are replaced by a stub that resolves from
   * an `outcome` command instead of running for real.
   *
   * `propertyTest()` generates the outcomes, so the adapter shrinks service
   * results alongside events; it requires `mode: 'executed'`. `testPaths()`
   * samples them, the same way it samples event payloads, in either mode: pure
   * mode sends the sampled `output` or `error` as the payload of the
   * `xstate.done.actor` / `xstate.error.actor` step the traversal took, and
   * executed mode resolves the stub with it. In executed mode, a source that a
   * path resolves but that is not declared here is stubbed with a synthesized
   * outcome.
   */
  readonly outcomes?: {
    readonly [src: string]: PropertyCommandGenerator<TKind, TestActorOutcome>;
  };
  /**
   * Event types a run may send, keyed by type: a generator for the payload, an
   * event descriptor, or an array of either.
   */
  readonly events?: TestEventGenerators<TSnapshot, TEvent, TKind>;
  /** The system under test, compared with the model after every stable step. */
  readonly sut?: TestSut<TSnapshot, TEvent>;
  /**
   * Per-state assertions run after every stable step. A `states` map on the
   * SUT session takes precedence over this one.
   */
  readonly states?: TestStateAssertions<TSnapshot, TEvent>;
  /** A second implementation compared with the model after every stable step. */
  readonly reference?: TestReference<TSnapshot, TEvent>;
  /** Machine input for every run. */
  readonly input?: TInput;
  /**
   * Starts every run from `snapshot` instead of the initial state.
   * `serializeSnapshot` produces the value recorded in replay fixtures.
   */
  readonly start?: {
    readonly snapshot: TSnapshot;
    readonly serializeSnapshot: (snapshot: TSnapshot) => unknown;
  };
  /**
   * Evaluated on every stable step. The campaign keeps the best (highest)
   * observed value, reports it as `coverage.exploration.target`, and, with
   * `frontiers: { strategy: 'target' }`, replays the prefixes that reached it
   * as frontiers for the next batch. Equivalent to calling `target()` from
   * the invariant.
   */
  readonly target?: (
    context: TestInvariantContext<TSnapshot, TEvent>
  ) => number;
  /**
   * Called once per run, after the runner has finished and been disposed.
   * `passed` is `false` when the run ended in a property failure.
   */
  readonly collect?: (
    trace: TestTrace<TSnapshot, TEvent>,
    info: { readonly passed: boolean; readonly runIndex: number }
  ) => void;
  /** Checked on every stable step; throws to fail the run. */
  readonly invariant?: TestInvariant<TSnapshot, TEvent>;
  /** Temporal properties checked on every stable step. */
  readonly temporal?: readonly TestTemporal<TSnapshot, TEvent>[];
  /**
   * States that at least one run must enter, as state values (`'a.b'`), state
   * node ids (`'#machine.a'`), or tags. Checked when the campaign ends. Each
   * target is reported in `coverage.temporal` as `reachable:<target>`.
   */
  readonly reachable?: readonly string[];
  /** Minimum label frequencies the campaign must reach. */
  readonly expectLabels?: TestLabelExpectations;
  /**
   * Saves the fixture of a failing campaign, and replays saved fixtures
   * before the next one. See {@link TestFailureStore}.
   */
  readonly failures?: TestFailureStore;
  /**
   * Prints `formatTestStatistics(coverage)` after a passing campaign: the
   * distribution of executed event cases and the share of runs per label.
   */
  readonly statistics?: boolean;
  /**
   * Projects a snapshot onto the value printed for each step of a failure
   * trace. Defaults to `{ value, context }` for machine snapshots.
   */
  readonly formatSnapshot?: (snapshot: TSnapshot) => unknown;
}

/**
 * The options only `propertyTest()` accepts.
 *
 * @experimental
 */
interface PropertyOptions<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
  TKind extends PropertyGeneratorKind = PropertyGeneratorKind
> {
  /** The generator engine. `@xstate/test` supplies the fast-check one. */
  readonly adapter: TestAdapter<TKind>;
  /**
   * Generators for runtime commands: `advance` (milliseconds), `checkpoint`
   * (`{ label? }`), and `stop` (`{}`).
   */
  readonly commands?: {
    readonly advance?: PropertyCommandGenerator<TKind, number>;
    readonly checkpoint?: PropertyCommandGenerator<
      TKind,
      { readonly label?: string }
    >;
    readonly stop?: PropertyCommandGenerator<TKind, Record<string, never>>;
  };
  /**
   * Prefixes to start runs from: fixed paths, `{ paths, select,
   * runsPerFrontier }`, `'auto'` (coverage-guided), or
   * `{ strategy: 'target' }` (targeted search).
   */
  readonly frontiers?:
    | readonly StatePath<TSnapshot, TEvent>[]
    | PropertyFrontierOptions<TSnapshot, TEvent>
    | 'auto'
    | PropertyAutoFrontierOptions
    | PropertyTargetFrontierOptions;
  /**
   * Swarm testing: each run only enables a seeded random subset of the
   * declared event cases, so rarely-reachable interleavings are not crowded
   * out by the most common ones. `true` enables at least half the cases.
   */
  readonly swarm?: boolean | PropertySwarmOptions;
  /**
   * Steers each run toward this share (0 to 1) of off-model steps: generated
   * events the model has no transition for. A pick that would move the run
   * away from the ratio is skipped, and fast-check moves on to its next
   * command; after 16 skips in a row the pick runs anyway. Skips use up
   * commands, so raise `maxCommands` with high ratios. `0` avoids off-model
   * steps where it can. Leave it out to take events as they are picked.
   */
  readonly offModelRatio?: number;
  /**
   * Sends up to this many generated events at once, in the same tick, like
   * concurrent requests (`'pure'` mode only). After a round, some order of
   * its events must explain what the SUT did: the observation must match the
   * model after that order, and, with `sut.accepted`, each reply must match
   * whether the model accepted the event at that point. Defaults to `1`.
   */
  readonly concurrency?: number;
  /**
   * Which orders of a round's events may explain the SUT. `'any'` (the
   * default) accepts every order, for a SUT that may reorder concurrent
   * calls (requests, workers, a network). `'sent'` accepts only the order
   * the events were sent in, for a SUT that handles calls in the order it
   * receives them, such as an in-process object called in one tick.
   */
  readonly roundOrder?: 'any' | 'sent';
  /**
   * Stops the campaign as soon as the condition holds. Coverage is
   * re-evaluated between batches of `batchRuns` runs. Without `until` (and
   * without `frontiers: 'auto'`) the adapter is invoked exactly once.
   */
  readonly until?: TestStopCondition;
  /** Runs per batch in a batched campaign. Defaults to 25. */
  readonly batchRuns?: number;
  /** Total runs a batched campaign may complete. Defaults to 100. */
  readonly maxRuns?: number;
}

/** @experimental */
export type PropertyTestOptions<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
  TInput,
  TKind extends PropertyGeneratorKind = PropertyGeneratorKind
> = TestOptions<TSnapshot, TEvent, TInput, TKind> &
  PropertyOptions<TSnapshot, TEvent, TKind>;

/**
 * Minimum frequencies required of labels recorded during the campaign.
 *
 * @experimental
 */
interface TestLabelExpectations {
  readonly [name: string]: {
    /** Minimum share of attempted runs that must record the label, `0`..`1`. */
    readonly min?: number;
    /** Minimum total occurrences of the label. */
    readonly minCount?: number;
  };
}

/**
 * Ratios are `covered / (covered + uncovered)`. Every listed key must hold;
 * `any` holds when at least one of its conditions does.
 * @experimental
 */
interface TestStopConditionObject {
  readonly stateNodes?: number;
  /** Require zero unknown entries in each dimension with a threshold. */
  readonly unknown?: 'fail';
  readonly transitions?: number;
  readonly transitionPairs?: number;
  /** The share of event cases executed at least once. */
  readonly eventCases?: number;
  readonly requirements?: number;
  readonly runs?: number;
  readonly timeMs?: number;
  readonly any?: readonly TestStopCondition[];
}

/** @experimental */
export type TestStopCondition =
  | TestStopConditionObject
  | ((coverage: TestCoverage) => boolean);

/**
 * Swarm testing options. See the `swarm` option.
 *
 * @experimental
 */
interface PropertySwarmOptions {
  /**
   * The fewest event cases a run may enable. Defaults to half the declared
   * cases, rounded up.
   */
  readonly minCases?: number;
  /** Campaign seed the per-run subsets are derived from. Defaults to `0`. */
  readonly seed?: number;
}

/**
 * Targeted search. See `frontiers: { strategy: 'target' }`.
 *
 * @experimental
 */
interface PropertyTargetFrontierOptions {
  readonly strategy: 'target';
  /** Best-scoring prefixes carried into the next batch. Defaults to 5. */
  readonly maxFrontiers?: number;
  /** Runs per frontier. Defaults to an even split of the batch. */
  readonly runsPerFrontier?: number;
}

/**
 * Coverage-guided exploration. See `frontiers: 'auto'`.
 *
 * @experimental
 */
interface PropertyAutoFrontierOptions {
  readonly strategy: 'uncovered';
  /** Frontiers explored per batch. Defaults to 5. */
  readonly maxFrontiers?: number;
  /** Runs per frontier. Defaults to an even split of the batch. */
  readonly runsPerFrontier?: number;
  /** Traversal limit for the shortest-path search. Defaults to 1000. */
  readonly limit?: number;
}

const DEFAULT_BATCH_RUNS = 25;
const DEFAULT_MAX_RUNS = 100;
const DEFAULT_MAX_FRONTIERS = 5;
const DEFAULT_FRONTIER_SEARCH_LIMIT = 1000;

function getCoverageRatio(dimension: TestCoverageDimension): number {
  const considered = dimension.covered.length + dimension.uncovered.length;
  return considered ? dimension.covered.length / considered : 1;
}

function getEventCaseRatio(coverage: TestCoverage): number {
  const cases = Object.values(coverage.eventCases);
  if (!cases.length) {
    return 1;
  }
  return cases.filter((counts) => counts.executed > 0).length / cases.length;
}

/**
 * Evaluates a {@link TestStopCondition} against aggregated coverage.
 *
 * @experimental
 */
function evaluateTestStopCondition(
  condition: TestStopCondition,
  coverage: TestCoverage,
  elapsedMs: number,
  inheritedUnknownPolicy?: 'fail'
): boolean {
  if (typeof condition === 'function') {
    return condition(coverage);
  }
  const unknownPolicy = condition.unknown ?? inheritedUnknownPolicy;
  const clauses: boolean[] = [];
  for (const key of [
    'stateNodes',
    'transitions',
    'transitionPairs',
    'requirements'
  ] as const) {
    const threshold = condition[key];
    if (threshold !== undefined) {
      const dimension = coverage[key];
      clauses.push(
        (unknownPolicy !== 'fail' || dimension.unknown.length === 0) &&
          getCoverageRatio(dimension) >= threshold
      );
    }
  }
  if (condition.eventCases !== undefined) {
    clauses.push(getEventCaseRatio(coverage) >= condition.eventCases);
  }
  if (condition.runs !== undefined) {
    clauses.push(coverage.exploration.completedRuns >= condition.runs);
  }
  if (condition.timeMs !== undefined) {
    clauses.push(elapsedMs >= condition.timeMs);
  }
  if (condition.any?.length) {
    clauses.push(
      condition.any.some((nested) =>
        evaluateTestStopCondition(nested, coverage, elapsedMs, unknownPolicy)
      )
    );
  }
  // An empty condition never stops the campaign.
  return clauses.length > 0 && clauses.every(Boolean);
}

function getSnapshotStateNodeIds(
  snapshot: Snapshot<unknown>
): readonly string[] {
  const nodes =
    (
      snapshot as {
        nodes?: readonly { id: string }[];
        _nodes?: readonly { id: string }[];
      }
    ).nodes ?? (snapshot as { _nodes?: readonly { id: string }[] })._nodes;
  return nodes?.map((node) => node.id) ?? [];
}

function getTransitionSourceId(id: string): string | undefined {
  try {
    const parsed = JSON.parse(id) as unknown[];
    return Array.isArray(parsed) && parsed[0] === 'transition'
      ? String(parsed[1])
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Picks the shortest paths that reach the state nodes owning the most
 * uncovered transitions, deduplicated by target configuration.
 */
function selectUncoveredFrontiers<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
>(
  paths: readonly StatePath<TSnapshot, TEvent>[],
  coverage: TestCoverage,
  maxFrontiers: number
): StatePath<TSnapshot, TEvent>[] {
  const uncoveredBySource = new Map<string, number>();
  for (const id of coverage.transitions.uncovered) {
    const source = getTransitionSourceId(id);
    if (source === undefined) {
      continue;
    }
    uncoveredBySource.set(source, (uncoveredBySource.get(source) ?? 0) + 1);
  }
  const ranked = [...uncoveredBySource].sort(
    ([leftId, left], [rightId, right]) =>
      right - left || leftId.localeCompare(rightId)
  );
  const selected: StatePath<TSnapshot, TEvent>[] = [];
  const seen = new Set<string>();
  for (const [sourceId] of ranked) {
    let best: StatePath<TSnapshot, TEvent> | undefined;
    for (const path of paths) {
      if (
        !path.steps.length ||
        !getSnapshotStateNodeIds(path.state).includes(sourceId)
      ) {
        continue;
      }
      if (!best || path.weight < best.weight) {
        best = path;
      }
    }
    if (!best) {
      continue;
    }
    const key = getPropertyConfigurationId(best.state);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    selected.push(best);
    if (selected.length >= maxFrontiers) {
      break;
    }
  }
  return selected;
}

function getLabelExpectationFailures(
  expectations: TestLabelExpectations,
  coverage: TestCoverage
): string[] {
  const failures: string[] = [];
  for (const [name, expectation] of Object.entries(expectations)) {
    const label = coverage.labels[name] ?? { count: 0, values: {}, share: 0 };
    if (expectation.min !== undefined && label.share < expectation.min) {
      failures.push(
        `${name}: share ${label.share.toFixed(3)} is below ${expectation.min}`
      );
    }
    if (
      expectation.minCount !== undefined &&
      label.count < expectation.minCount
    ) {
      failures.push(
        `${name}: count ${label.count} is below ${expectation.minCount}`
      );
    }
  }
  return failures;
}

function getFrontierId<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
>(frontier: StatePath<TSnapshot, TEvent>): string {
  return JSON.stringify([
    'frontier',
    getPropertyConfigurationId(frontier.state),
    frontier.steps
      .map((step) => step.event)
      .filter((event) => event.type !== XSTATE_INIT)
  ]);
}

interface PropertyExplorationAccumulator {
  strategy: 'property' | 'paths';
  mode: TestMode;
  configuredRuns: number;
  configuredRunsOverride: number | null;
  stoppedBecause: TestStoppedBecause;
  configuredRunsUnknown: boolean;
  completedRuns: number;
  maximumSequenceLength: number | null;
  maximumSequenceLengthUnknown: boolean;
  frontiers: TestExplorationFrontier[];
  seeds: TestExplorationSeed[];
  swarmRuns: number;
  swarmEnabledTotal: number;
  swarmUsed: boolean;
  targetBest: number;
  targetLabel: string | undefined;
  targetImprovements: number;
  truncationReasons: Set<string>;
}

/** A prefix that reached a good target value, kept for the next batch. */
interface PropertyTargetCandidate<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> {
  readonly value: number;
  readonly key: string;
  readonly events: readonly TEvent[];
  readonly state: TSnapshot;
}

/** The swarm-subset PRNG: mulberry32 on a seed offset from the campaign's. */
function createSwarmRng(seed: number): () => number {
  return createSeededRng(seed ^ 0x9e3779b9);
}

function finalizeExploration(
  coverage: MutableTestCoverage,
  accumulator: PropertyExplorationAccumulator
): TestExplorationBounds {
  const maximumSequenceLength = accumulator.maximumSequenceLengthUnknown
    ? null
    : accumulator.maximumSequenceLength;
  if (
    maximumSequenceLength !== null &&
    coverage.maximumObservedSequenceLength >= maximumSequenceLength
  ) {
    accumulator.truncationReasons.add('maximum sequence length reached');
  }
  return {
    strategy: accumulator.strategy,
    mode: accumulator.mode,
    configuredRuns:
      accumulator.configuredRunsOverride ??
      (accumulator.configuredRunsUnknown ? null : accumulator.configuredRuns),
    stoppedBecause: accumulator.stoppedBecause,
    completedRuns: accumulator.completedRuns,
    attemptedRuns: coverage.runs,
    shrinkRuns: coverage.shrinkRuns,
    maximumSequenceLength,
    maximumObservedSequenceLength: coverage.maximumObservedSequenceLength,
    frontiers: accumulator.frontiers.slice(),
    seeds: accumulator.seeds.slice(),
    swarm: accumulator.swarmUsed
      ? ({
          runs: accumulator.swarmRuns,
          averageEnabled: accumulator.swarmRuns
            ? accumulator.swarmEnabledTotal / accumulator.swarmRuns
            : 0
        } satisfies TestExplorationSwarm)
      : null,
    target: {
      best: accumulator.targetBest,
      label: accumulator.targetLabel,
      improvements: accumulator.targetImprovements
    } satisfies TestExplorationTarget,
    truncated: accumulator.truncationReasons.size > 0,
    truncationReasons: [...accumulator.truncationReasons].sort(),
    pendingActorSteps: coverage.pendingActorSteps
  };
}

/**
 * Warns about bounded temporal properties whose bound exceeds the longest
 * sequence the campaign can produce: they can never fail.
 */
function getVacuityWarnings(
  temporal: readonly TestTemporal<any, any>[],
  exploration: TestExplorationBounds
): string[] {
  if (exploration.maximumSequenceLength === null) {
    return [];
  }
  const longest =
    exploration.maximumSequenceLength +
    Math.max(
      0,
      ...exploration.frontiers.map((frontier) => frontier.prefixLength)
    );
  const warnings: string[] = [];
  for (const definition of temporal) {
    if (
      (definition.type === 'eventually' ||
        definition.type === 'until' ||
        definition.type === 'respond') &&
      definition.within !== undefined &&
      definition.within > longest
    ) {
      warnings.push(
        `${definition.type} "${definition.id}" has within ${definition.within}, but the longest sequence is ${longest} steps, so it can never fail`
      );
    }
  }
  return warnings;
}

/** Matches a `reachable` target against a snapshot. */
function matchesReachableTarget(
  snapshot: Snapshot<unknown>,
  target: string
): boolean {
  if (matchesStateKey(snapshot, target)) {
    return true;
  }
  const hasTag = (snapshot as { hasTag?: (tag: string) => boolean }).hasTag;
  return typeof hasTag === 'function' && hasTag.call(snapshot, target);
}

/**
 * The default {@link TestFailureStore} key: the machine id plus a hash of the
 * event cases and oracles, so campaigns that test the same machine
 * differently do not replay each other's fixtures.
 */
function getDefaultFailureKey(
  logic: unknown,
  caseIds: readonly string[],
  temporal: readonly TestTemporal<any, any>[],
  options: TestOptions<any, any, any, any>
): string {
  const signature = JSON.stringify({
    events: [...caseIds].sort(),
    temporal: temporal.map(({ type, id }) => `${type}:${id}`).sort(),
    invariant: !!options.invariant,
    sut: !!options.sut,
    reference: !!options.reference,
    states: Object.keys(options.states ?? {}).sort(),
    mode: options.mode ?? 'pure',
    // Only set for 'sent', so suites with the default keep their saved failures.
    ...((options as { roundOrder?: string }).roundOrder === 'sent'
      ? { roundOrder: 'sent' }
      : {})
  });
  const id = (logic as { id?: unknown }).id;
  return `${typeof id === 'string' && id ? id : 'machine'}-${fnv1a(signature)
    .toString(16)
    .padStart(8, '0')}`;
}

/**
 * Runs generated event and command sequences against the model, and the
 * system under test when one is given, checking every oracle on every stable
 * step. Resolves with the campaign's coverage and throws a
 * {@link ModelTestFailureError} on the first failure. Requires an `adapter`;
 * `@xstate/test` exports a version with fast-check built in.
 * @experimental
 */
export async function propertyTest<
  TSource extends ActorLogic<any, any, any>,
  TKind extends PropertyGeneratorKind
>(
  source: TSource,
  options: PropertyTestOptions<
    SnapshotFromSource<TSource>,
    EventFromSource<TSource>,
    InputFromSource<TSource>,
    TKind
  >
): Promise<{ coverage: TestCoverage }> {
  const mode: TestMode = options.mode ?? 'pure';
  if (mode === 'pure' && (options.actors || options.outcomes)) {
    throw new Error(
      "Property `actors` and `outcomes` require `mode: 'executed'`"
    );
  }
  const outcomeRegistry = new PropertyOutcomeRegistry();
  const providedActors: Record<string, ActorLogic<any, any, any>> = {
    ...options.actors
  };
  for (const src of Object.keys(options.outcomes ?? {})) {
    providedActors[src] = createOutcomeStub(src);
  }
  // Coverage ids are keyed by transition-definition identity, so the machine
  // that gets provided must be the same one coverage is declared from.
  const logic = Object.keys(providedActors).length
    ? provideActors(source as ActorLogic<any, any, any>, providedActors)
    : (source as ActorLogic<any, any, any>);
  const { cases: events, descriptors: eventDescriptors } =
    normalizeEventDescriptors<
      SnapshotFromSource<TSource>,
      EventFromSource<TSource>
    >((options.events ?? {}) as Readonly<Record<string, unknown>>);
  const derivedInputs =
    (options as { [implicitInputTypes]?: ReadonlySet<string> })[
      implicitInputTypes
    ] ?? new Set<string>();
  const receiveInputs = [...new Set(events.map((entry) => entry.type))].filter(
    (type) => !derivedInputs.has(type)
  );
  const commands: PropertyGeneratedCommand[] = [];
  for (const type of ['advance', 'checkpoint', 'stop'] as const) {
    const configured = options.commands?.[type];
    if (configured === undefined) {
      continue;
    }
    const descriptor = isEventDescriptorObject(configured)
      ? (configured as PropertyCommandDescriptor<unknown>)
      : { generate: configured as unknown };
    commands.push({
      type,
      generator: descriptor.generate,
      weight: assertTestWeight(descriptor.weight, `"${type}" command`)
    });
  }
  for (const [src, configured] of Object.entries(options.outcomes ?? {})) {
    const descriptor = isEventDescriptorObject(configured)
      ? (configured as PropertyCommandDescriptor<unknown>)
      : { generate: configured as unknown };
    commands.push({
      type: 'outcome',
      src,
      generator: descriptor.generate,
      weight: assertTestWeight(
        descriptor.weight,
        `"outcome" command for "${src}"`
      )
    });
  }
  if (options.start && typeof options.start.serializeSnapshot !== 'function') {
    throw new Error(
      'Property tests starting from a snapshot require a `start.serializeSnapshot` function'
    );
  }
  const temporal: readonly TestTemporal<
    SnapshotFromSource<TSource>,
    EventFromSource<TSource>
  >[] = [
    ...(options.temporal ?? []),
    ...(options.reachable ?? []).map((target) => ({
      type: 'sometimes' as const,
      id: `reachable:${target}`,
      predicate: ({ snapshot }: { snapshot: Snapshot<unknown> }) =>
        matchesReachableTarget(snapshot, target)
    }))
  ];
  const coverage = createTestCoverage(logic);
  for (const event of events) {
    declarePropertyEventCase(coverage, event.caseId, event.weight);
  }
  const exploration: PropertyExplorationAccumulator = {
    strategy: 'property',
    mode,
    configuredRuns: 0,
    configuredRunsOverride: null,
    stoppedBecause: 'budget',
    configuredRunsUnknown: false,
    completedRuns: 0,
    maximumSequenceLength: 0,
    maximumSequenceLengthUnknown: false,
    frontiers: [],
    seeds: [],
    swarmRuns: 0,
    swarmEnabledTotal: 0,
    swarmUsed: !!options.swarm,
    targetBest: -Infinity,
    targetLabel: undefined,
    targetImprovements: 0,
    truncationReasons: new Set()
  };
  const configuredFrontiers = options.frontiers;
  const autoFrontierOptions: PropertyAutoFrontierOptions | null =
    configuredFrontiers === 'auto'
      ? { strategy: 'uncovered' }
      : configuredFrontiers &&
          !Array.isArray(configuredFrontiers) &&
          (configuredFrontiers as PropertyAutoFrontierOptions).strategy ===
            'uncovered'
        ? (configuredFrontiers as PropertyAutoFrontierOptions)
        : null;
  const targetFrontierOptions: PropertyTargetFrontierOptions | null =
    configuredFrontiers &&
    !Array.isArray(configuredFrontiers) &&
    (configuredFrontiers as PropertyTargetFrontierOptions).strategy === 'target'
      ? (configuredFrontiers as PropertyTargetFrontierOptions)
      : null;
  const frontierOptions: PropertyFrontierOptions<
    SnapshotFromSource<TSource>,
    EventFromSource<TSource>
  > | null = Array.isArray(configuredFrontiers)
    ? { paths: configuredFrontiers }
    : configuredFrontiers && !autoFrontierOptions && !targetFrontierOptions
      ? (configuredFrontiers as PropertyFrontierOptions<
          SnapshotFromSource<TSource>,
          EventFromSource<TSource>
        >)
      : null;
  const frontierContexts = (frontierOptions?.paths ?? []).map(
    (frontier, index) => ({ frontier, index, id: getFrontierId(frontier) })
  );
  for (const context of frontierContexts) {
    declarePropertyFrontier(coverage, context.id);
  }
  const selectedFrontiers = frontierContexts.filter(
    (context) => frontierOptions?.select?.(context) ?? true
  );
  const scenarios: Array<
    | PropertyFrontierContext<
        SnapshotFromSource<TSource>,
        EventFromSource<TSource>
      >
    | undefined
  > = frontierOptions ? selectedFrontiers : [undefined];

  type Scenario =
    | PropertyFrontierContext<
        SnapshotFromSource<TSource>,
        EventFromSource<TSource>
      >
    | undefined;

  if (
    options.offModelRatio !== undefined &&
    !(options.offModelRatio >= 0 && options.offModelRatio <= 1)
  ) {
    throw new Error('offModelRatio must be a number from 0 to 1');
  }
  const concurrency = options.concurrency ?? 1;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4) {
    throw new Error('concurrency must be an integer from 1 to 4');
  }
  if (concurrency > 1 && (options.mode ?? 'pure') !== 'pure') {
    throw new Error("concurrency rounds need mode: 'pure'");
  }
  if (
    options.roundOrder !== undefined &&
    options.roundOrder !== 'any' &&
    options.roundOrder !== 'sent'
  ) {
    throw new Error("roundOrder must be 'any' or 'sent'");
  }
  const swarmOptions: PropertySwarmOptions | null = options.swarm
    ? options.swarm === true
      ? {}
      : options.swarm
    : null;
  const swarmCaseIds = events.map((event) => event.caseId);
  const swarmMinimum = Math.max(
    1,
    Math.min(
      swarmCaseIds.length,
      swarmOptions?.minCases ?? Math.ceil(swarmCaseIds.length / 2)
    )
  );
  const swarmSeed = swarmOptions?.seed ?? 0;
  /** The enabled subset for one run. Deterministic in `swarmSeed + runIndex`. */
  const selectSwarmCases = (runIndex: number): readonly string[] => {
    const rng = createSwarmRng(swarmSeed + runIndex * 0x2545f491);
    const shuffled = swarmCaseIds.slice();
    for (let index = shuffled.length - 1; index > 0; index--) {
      const swapWith = Math.floor(rng() * (index + 1));
      [shuffled[index], shuffled[swapWith]] = [
        shuffled[swapWith],
        shuffled[index]
      ];
    }
    const count =
      swarmMinimum + Math.floor(rng() * (shuffled.length - swarmMinimum + 1));
    return shuffled.slice(0, count).sort();
  };
  // Shrinking re-runs the failing scenario, so the enabled subset is frozen to
  // the one the failing run used as soon as a run fails.
  let frozenSwarm: readonly string[] | undefined;
  // Each run gets its own seed for `sut.create()`; shrinking reuses the
  // failing run's seed so the counterexample keeps the same nondeterminism.
  let frozenRunSeed: number | undefined;
  const deriveRunSeed = (runIndex: number): number =>
    Math.floor(createSeededRng(runIndex * 0x2545f491 + 0x632be5ab)() * 2 ** 32);
  const targetCandidates: PropertyTargetCandidate<
    SnapshotFromSource<TSource>,
    EventFromSource<TSource>
  >[] = [];
  const targetFrontierLimit =
    targetFrontierOptions?.maxFrontiers ?? DEFAULT_MAX_FRONTIERS;
  let failureSeen = false;
  const failureStore = options.failures;
  const failureKey = failureStore
    ? (failureStore.key ??
      getDefaultFailureKey(
        logic,
        events.map((event) => event.caseId),
        temporal,
        options
      ))
    : undefined;
  const complete = async (result: TestSutCompleteContext) => {
    try {
      await options.sut?.complete?.(result);
    } catch {
      // Publishing artifacts must not mask the campaign's result.
    }
  };
  /** Saves the failure's fixture and adds `Saved: <location>` to its message. */
  const saveFailure = async (
    failure: ModelTestFailureError<any, any>
  ): Promise<ModelTestFailureError<any, any>> => {
    if (
      !failureStore ||
      !failure.fixture ||
      // A fixture that starts from a snapshot needs `restoreSnapshot` to
      // replay, which the options do not carry.
      failure.fixture.start.type !== 'input'
    ) {
      return failure;
    }
    let note: string;
    try {
      const location = await failureStore.onFailure(
        failure.fixture,
        failureKey!,
        failure
      );
      if (!location) {
        return failure;
      }
      note = `Saved: ${location}`;
    } catch (error) {
      // A store that cannot write must not hide the counterexample.
      note = `Not saved: ${error instanceof Error ? error.message : String(error)}`;
    }
    return new ModelTestFailureError(
      failure.summary,
      failure.trace,
      failure.cause,
      failure.replay,
      failure.fixture,
      failure.coverage,
      failure.format,
      {
        ...failure.extras,
        notes: [...(failure.extras?.notes ?? []), note]
      }
    );
  };

  const recordRun = (
    runner: PropertyScenarioRunner<
      SnapshotFromSource<TSource>,
      EventFromSource<TSource>
    >,
    runIndex: number,
    enabled: readonly string[] | undefined
  ): void => {
    const passed = runner.isFinished();
    if (!passed) {
      // Every later run the adapter starts is a shrink attempt.
      failureSeen = true;
    }
    if (swarmOptions && !passed && !frozenSwarm) {
      frozenSwarm = enabled;
    }
    if (!passed && frozenRunSeed === undefined) {
      frozenRunSeed = runner.getRunSeed();
    }
    let trace:
      | TestTrace<SnapshotFromSource<TSource>, EventFromSource<TSource>>
      | undefined;
    try {
      trace = runner.getTrace();
    } catch {
      return;
    }
    for (const observation of runner.getTargetObservations()) {
      if (observation.value > exploration.targetBest) {
        exploration.targetBest = observation.value;
        exploration.targetLabel = observation.label;
        exploration.targetImprovements++;
      }
      if (!targetFrontierOptions) {
        continue;
      }
      const prefix = trace.timeline.slice(0, observation.index);
      const prefixEvents = prefix
        .filter(
          (
            entry
          ): entry is TestEventTimelineEntry<
            SnapshotFromSource<TSource>,
            EventFromSource<TSource>
          > => entry.kind === 'event'
        )
        .map((entry) => entry.command);
      // Prefixes replay as frontier steps, which carry no off-model policy, so
      // a prefix with an off-model step (for example an expected SUT
      // rejection) would not replay the same way.
      if (
        !prefixEvents.length ||
        prefixEvents.some(
          (entry) => entry.origin === 'receive' || entry.offModel !== undefined
        )
      ) {
        continue;
      }
      const prefixInputs = prefixEvents.map((entry) => entry.event);
      const key = JSON.stringify(prefixInputs);
      if (targetCandidates.some((candidate) => candidate.key === key)) {
        continue;
      }
      targetCandidates.push({
        value: observation.value,
        key,
        events: prefixInputs,
        state:
          prefix.length > 0
            ? prefix[prefix.length - 1].snapshot
            : trace.initialSnapshot
      });
    }
    targetCandidates.sort(
      (left, right) =>
        right.value - left.value ||
        left.events.length - right.events.length ||
        (left.key < right.key ? -1 : 1)
    );
    targetCandidates.length = Math.min(
      targetCandidates.length,
      targetFrontierLimit * 4
    );
    options.collect?.(trace, { passed, runIndex });
  };

  const runScenario = async (
    frontierContext: Scenario,
    runBudget: number | undefined,
    runOffset: number | undefined
  ): Promise<void> => {
    const prefixEvents = frontierContext
      ? frontierContext.frontier.steps
          .map((step) => step.event)
          .filter((event) => event.type !== XSTATE_INIT)
      : [];
    if (
      runBudget !== undefined &&
      (!Number.isInteger(runBudget) || runBudget < 1)
    ) {
      throw new Error('runsPerFrontier must return a positive integer');
    }
    const attemptedRunsBefore = coverage.runs;
    let scenarioRunCount = 0;
    const result = await options.adapter.run({
      events,
      commands,
      runBudget,
      runOffset,
      ...(concurrency > 1 ? { concurrency } : {}),
      createEvent: (type, payload) => {
        assertEventPayload(payload, type);
        return { ...payload, type } as EventFromSource<TSource>;
      },
      createRunner: () => {
        coverage.runs++;
        if (failureSeen) {
          coverage.shrinkRuns++;
        }
        const runIndex = (runOffset ?? 0) + scenarioRunCount++;
        const runner = new PropertyScenarioRunner(
          logic as ActorLogic<
            SnapshotFromSource<TSource>,
            EventFromSource<TSource>,
            unknown
          >,
          options.input,
          options.start?.snapshot,
          options.start?.serializeSnapshot,
          prefixEvents,
          frontierContext?.id,
          options.sut,
          options.states,
          options.reference,
          options.invariant,
          temporal,
          eventDescriptors,
          coverage,
          mode === 'executed'
            ? {
                mode,
                registry: outcomeRegistry,
                stubbedSources: Object.keys(options.outcomes ?? {})
              }
            : undefined
        );
        if (options.target) {
          runner.setTargetFunction(options.target);
        }
        if (options.offModelRatio !== undefined) {
          runner.setOffModelRatio(options.offModelRatio);
        }
        if (options.roundOrder === 'sent') {
          runner.setRoundOrder('sent');
        }
        runner.setReceiveInputs(receiveInputs, derivedInputs);
        runner.setFormatSnapshot(options.formatSnapshot);
        runner.setRunSeed(frozenRunSeed ?? deriveRunSeed(runIndex));
        if (failureSeen) {
          runner.markShrinkRun();
        }
        let enabled: readonly string[] | undefined;
        if (swarmOptions) {
          enabled = frozenSwarm ?? selectSwarmCases(runIndex);
          runner.setSwarm(enabled);
          exploration.swarmRuns++;
          exploration.swarmEnabledTotal += enabled.length;
        }
        const dispose = runner.dispose.bind(runner);
        (
          runner as PropertyScenarioRunner<
            SnapshotFromSource<TSource>,
            EventFromSource<TSource>
          > & { dispose: () => Promise<void> }
        ).dispose = async () => {
          try {
            await dispose();
          } finally {
            recordRun(runner, runIndex, enabled);
          }
        };
        return runner;
      }
    });

    const configuredRuns = result.exploration.configuredRuns;
    if (configuredRuns === null) {
      exploration.configuredRunsUnknown = true;
    } else {
      exploration.configuredRuns += configuredRuns;
    }
    exploration.completedRuns += result.runs;
    const maximumSequenceLength = result.exploration.maximumSequenceLength;
    if (maximumSequenceLength === null) {
      exploration.maximumSequenceLengthUnknown = true;
    } else {
      exploration.maximumSequenceLength = Math.max(
        exploration.maximumSequenceLength ?? 0,
        maximumSequenceLength
      );
    }
    const frontierId =
      frontierContext?.id ?? JSON.stringify(['frontier', 'initial']);
    exploration.frontiers.push({
      id: frontierId,
      prefixLength: prefixEvents.length,
      runBudget: runBudget ?? null,
      configuredRuns,
      completedRuns: result.runs,
      attemptedRuns: coverage.runs - attemptedRunsBefore
    });
    exploration.seeds.push({
      frontierId,
      engine: result.exploration.engine,
      seed: result.exploration.seed,
      path: result.exploration.path
    });
    for (const reason of result.exploration.truncationReasons ?? []) {
      exploration.truncationReasons.add(reason);
    }
    if (
      result.exploration.truncated &&
      !(result.exploration.truncationReasons?.length ?? 0)
    ) {
      exploration.truncationReasons.add('adapter reported truncation');
    }

    if (result.error !== undefined) {
      exploration.stoppedBecause = 'failure';
      if (result.error instanceof ModelTestFailureError) {
        const failure = await saveFailure(
          new ModelTestFailureError(
            result.error.summary,
            result.error.trace,
            result.error.cause,
            result.replay,
            result.error.fixture,
            snapshotCoverage(),
            result.error.format,
            result.report
              ? { ...result.error.extras, report: result.report }
              : result.error.extras
          )
        );
        await complete({ passed: false, failure });
        throw failure;
      }
      const error =
        result.error instanceof Error
          ? result.error
          : new Error('Property adapter failed', { cause: result.error });
      await complete({ passed: false, failure: error });
      throw error;
    }
  };

  const snapshotCoverage = () => {
    const bounds = finalizeExploration(coverage, exploration);
    coverage.temporal.warnings = getVacuityWarnings(temporal, bounds);
    return finalizeTestCoverage(coverage, bounds);
  };

  if (failureStore && failureStore.replay !== false) {
    for (const stored of await failureStore.load(failureKey!)) {
      try {
        await replayTest(logic, stored.fixture, {
          invariant: options.invariant,
          temporal,
          reference: options.reference,
          sut: options.sut,
          states: options.states,
          formatSnapshot: options.formatSnapshot,
          actors: options.actors
        } as never);
      } catch (error) {
        if (error instanceof ReplayNotReproducedError) {
          // A different legal output leaves the original failure untested.
          if (!error.output) {
            await failureStore.remove?.(stored, failureKey!);
          }
          continue;
        }
        if (error instanceof ModelTestFailureError) {
          const failure = new ModelTestFailureError(
            `${error.summary} (replayed from ${stored.location ?? 'the failure store'})`,
            error.trace,
            error.cause,
            error.replay,
            error.fixture,
            error.coverage,
            error.format,
            error.extras
          );
          await complete({ passed: false, failure });
          throw failure;
        }
        throw error;
      }
    }
    if (failureStore.replay === 'only') {
      exploration.stoppedBecause = 'replay';
      const replayed = snapshotCoverage();
      await complete({ passed: true });
      return { coverage: replayed };
    }
  }
  const getStaticRunBudget = (frontierContext: Scenario) =>
    frontierContext
      ? typeof frontierOptions?.runsPerFrontier === 'function'
        ? frontierOptions.runsPerFrontier(frontierContext)
        : frontierOptions?.runsPerFrontier
      : undefined;

  if (!options.until && !autoFrontierOptions && !targetFrontierOptions) {
    for (const frontierContext of scenarios) {
      await runScenario(
        frontierContext,
        getStaticRunBudget(frontierContext),
        undefined
      );
    }
  } else {
    const maxRuns = options.maxRuns ?? DEFAULT_MAX_RUNS;
    const batchRuns = Math.max(
      1,
      Math.min(options.batchRuns ?? DEFAULT_BATCH_RUNS, maxRuns)
    );
    exploration.configuredRunsOverride = maxRuns;
    const startedAt = Date.now();
    let shortestPaths:
      | StatePath<SnapshotFromSource<TSource>, EventFromSource<TSource>>[]
      | null = null;
    const getShortestPathsOnce = () => {
      if (shortestPaths) {
        return shortestPaths;
      }
      try {
        shortestPaths = getShortestPaths(logic as any, {
          input: options.input,
          limit: autoFrontierOptions?.limit ?? DEFAULT_FRONTIER_SEARCH_LIMIT
        }) as StatePath<
          SnapshotFromSource<TSource>,
          EventFromSource<TSource>
        >[];
      } catch {
        // An unenumerable machine simply falls back to random exploration.
        shortestPaths = [];
      }
      return shortestPaths;
    };
    let nextFrontierIndex = 0;
    const getAutoScenarios = (
      budget: number
    ): [Scenario, number | undefined][] => {
      const paths = selectUncoveredFrontiers(
        getShortestPathsOnce(),
        snapshotCoverage(),
        autoFrontierOptions!.maxFrontiers ?? DEFAULT_MAX_FRONTIERS
      );
      if (!paths.length) {
        return [[undefined, budget]];
      }
      const perFrontier =
        autoFrontierOptions!.runsPerFrontier ??
        Math.max(1, Math.floor(budget / paths.length));
      return paths.map((frontier) => {
        const id = getFrontierId(frontier);
        declarePropertyFrontier(coverage, id);
        return [{ frontier, index: nextFrontierIndex++, id }, perFrontier] as [
          Scenario,
          number | undefined
        ];
      });
    };

    let nextTargetIndex = 0;
    const getTargetScenarios = (
      budget: number
    ): [Scenario, number | undefined][] => {
      const candidates = targetCandidates.slice(0, targetFrontierLimit);
      if (!candidates.length) {
        return [[undefined, budget]];
      }
      const perFrontier =
        targetFrontierOptions!.runsPerFrontier ??
        Math.max(1, Math.floor(budget / candidates.length));
      return candidates.map((candidate) => {
        const frontier = {
          state: candidate.state,
          steps: candidate.events.map((event) => ({
            state: candidate.state,
            event
          })),
          weight: candidate.events.length
        } as unknown as StatePath<
          SnapshotFromSource<TSource>,
          EventFromSource<TSource>
        >;
        const id = getFrontierId(frontier);
        declarePropertyFrontier(coverage, id);
        return [{ frontier, index: nextTargetIndex++, id }, perFrontier] as [
          Scenario,
          number | undefined
        ];
      });
    };

    while (exploration.completedRuns < maxRuns) {
      const runsBeforeBatch = exploration.completedRuns;
      const budget = Math.min(batchRuns, maxRuns - exploration.completedRuns);
      const batch: [Scenario, number | undefined][] = autoFrontierOptions
        ? getAutoScenarios(budget)
        : targetFrontierOptions
          ? getTargetScenarios(budget)
          : scenarios.map((frontierContext) => [
              frontierContext,
              Math.min(getStaticRunBudget(frontierContext) ?? budget, budget)
            ]);
      for (const [frontierContext, scenarioBudget] of batch) {
        await runScenario(
          frontierContext,
          scenarioBudget,
          exploration.completedRuns
        );
        if (exploration.completedRuns >= maxRuns) {
          break;
        }
      }
      if (exploration.completedRuns === runsBeforeBatch) {
        // The adapter reported no completed runs for a whole batch, so looping
        // again would spin forever.
        exploration.truncationReasons.add('adapter made no progress');
        break;
      }
      if (
        options.until &&
        evaluateTestStopCondition(
          options.until,
          snapshotCoverage(),
          Date.now() - startedAt
        )
      ) {
        exploration.stoppedBecause = 'until';
        break;
      }
    }
  }

  const finalCoverage = snapshotCoverage();
  const campaignFailures: string[] = [];
  const completedRuns = finalCoverage.exploration.completedRuns;
  const reachableCount = options.reachable?.length ?? 0;
  for (const [index, definition] of temporal.entries()) {
    if (
      definition.type !== 'sometimes' ||
      finalCoverage.temporal.satisfied.includes(definition.id)
    ) {
      continue;
    }
    coverage.temporal.campaignFailed.add(definition.id);
    const reachableIndex = index - (temporal.length - reachableCount);
    campaignFailures.push(
      reachableIndex >= 0
        ? `reachable "${options.reachable![reachableIndex]}" was not entered in ${completedRuns} run(s)`
        : `sometimes "${definition.id}" did not hold in ${completedRuns} run(s)`
    );
  }
  if (campaignFailures.length) {
    const error = new TestCampaignError(campaignFailures, snapshotCoverage());
    await complete({ passed: false, failure: error });
    throw error;
  }
  if (options.expectLabels) {
    const failures = getLabelExpectationFailures(
      options.expectLabels,
      finalCoverage
    );
    if (failures.length) {
      const error = new Error(
        `Property label expectations were not met:\n${failures
          .map((failure) => `  - ${failure}`)
          .join('\n')}`
      ) as Error & { coverage: TestCoverage };
      error.name = 'PropertyLabelExpectationError';
      error.coverage = finalCoverage;
      await complete({ passed: false, failure: error });
      throw error;
    }
  }

  if (options.statistics) {
    console.log(formatTestStatistics(finalCoverage));
  }
  await complete({ passed: true });
  return { coverage: finalCoverage };
}

/**
 * Replaying an `advance` command in pure mode (no executed actor, no SUT
 * clock) only records the command: the events the original run's clock
 * delivered are replayed from the `event` entries that follow it, each marked
 * `origin: 'clock'`. This asserts the fixture still carries those entries in
 * order, so a hand-edited or re-serialized fixture cannot silently drop the
 * delivered events and replay a different timeline.
 *
 * Only a prefix check: a run that failed part-way through a delivery batch
 * legitimately records fewer clock entries than `deliveredEvents`.
 */
function assertReplayFixtureClockEvents(
  fixture: TestFixture | LegacyPortablePropertyReplayFixture
): void {
  const timeline = normalizeFixtureTimeline(fixture);
  for (let index = 0; index < timeline.length; index++) {
    const command = timeline[index].command;
    if (command.type !== 'advance' || !command.deliveredEvents?.length) {
      continue;
    }
    for (let offset = 0; offset < command.deliveredEvents.length; offset++) {
      const next = timeline[index + 1 + offset]?.command;
      if (!next) {
        // The run ended inside this delivery batch.
        break;
      }
      if (next.type !== 'event' || next.origin !== 'clock') {
        throw new Error(
          `Property replay fixture is inconsistent: the \`advance\` command at entry ${index} recorded ${command.deliveredEvents.length} delivered event(s), but entry ${index + 1 + offset} is not a clock-delivered event`
        );
      }
      if (!defaultEquivalent(next.event, command.deliveredEvents[offset])) {
        throw new Error(
          `Property replay fixture is inconsistent: the \`advance\` command at entry ${index} recorded ${JSON.stringify(command.deliveredEvents[offset])} as delivered event ${offset}, but entry ${index + 1 + offset} replays ${JSON.stringify(next.event)}`
        );
      }
    }
  }
}

function normalizeFixtureTimeline(
  fixture: TestFixture | LegacyPortablePropertyReplayFixture
): readonly PortableTestTimelineEntry[] {
  if (fixture.formatVersion === 2) {
    return fixture.timeline;
  }
  return [
    ...fixture.prefixEvents.map((event) => ({
      kind: 'event' as const,
      command: {
        type: 'event' as const,
        event: event as EventObject,
        phase: 'prefix' as const,
        origin: 'frontier' as const
      }
    })),
    ...fixture.events.map((event) => ({
      kind: 'event' as const,
      command: {
        type: 'event' as const,
        event: event as EventObject,
        phase: 'generated' as const,
        origin: 'generator' as const
      }
    }))
  ];
}

/**
 * Thrown by `replayTest()` when the recorded failure does not recur or when
 * the SUT takes a different legal output branch.
 * @experimental
 */
export class ReplayNotReproducedError extends Error {
  public override readonly name = 'ReplayNotReproducedError';

  public constructor(
    /** The step the fixture recorded the failure at. */
    public readonly step: number,
    /** Present when the SUT took a different legal output branch. */
    public readonly output?: {
      readonly expected?: EventObject;
      readonly observed: EventObject;
      readonly beforeInput?: true;
    }
  ) {
    const expected = output?.expected
      ? `${output.beforeInput ? 'input' : 'output'} ${formatEventForTrace(output.expected)}`
      : 'end of fixture';
    super(
      output
        ? `Property replay diverged at step ${step}: expected ${expected}, observed legal output ${formatEventForTrace(output.observed)}`
        : `Property replay did not reproduce the recorded failure at step ${step}`
    );
  }
}

/**
 * Replays a {@link TestFixture} without a generator. Resolves with the
 * replayed trace; see the `expect` option for how failures are reported.
 * @experimental
 */
export async function replayTest<TSource extends ActorLogic<any, any, any>>(
  source: TSource,
  fixture: TestFixture | LegacyPortablePropertyReplayFixture,
  options: {
    readonly invariant?: TestInvariant<
      SnapshotFromSource<TSource>,
      EventFromSource<TSource>
    >;
    readonly temporal?: readonly TestTemporal<
      SnapshotFromSource<TSource>,
      EventFromSource<TSource>
    >[];
    readonly reference?: TestReference<
      SnapshotFromSource<TSource>,
      EventFromSource<TSource>
    >;
    readonly sut?: TestSut<
      SnapshotFromSource<TSource>,
      EventFromSource<TSource>
    >;
    readonly states?: TestStateAssertions<
      SnapshotFromSource<TSource>,
      EventFromSource<TSource>
    >;
    readonly restoreSnapshot?: (
      snapshot: unknown
    ) => SnapshotFromSource<TSource>;
    /** See the `formatSnapshot` option of `propertyTest()`. */
    readonly formatSnapshot?: (
      snapshot: SnapshotFromSource<TSource>
    ) => unknown;
    /**
     * Defaults to the mode recorded in the fixture. In `'executed'` mode the
     * replay drives a real actor, and every invoke source the fixture
     * recorded an outcome for is replaced by a stub that replays those
     * outcomes, so no real service is called.
     */
    readonly mode?: TestMode;
    /** Actor logic to provide before replaying. Executed mode only. */
    readonly actors?: Readonly<Record<string, ActorLogic<any, any, any>>>;
    /**
     * `'failure'` (the default) expects the fixture to reproduce its recorded
     * failure, and throws {@link ReplayNotReproducedError} when it
     * does not. `'pass'` expects the whole timeline to replay cleanly, and
     * lets any property failure through.
     */
    readonly expect?: 'failure' | 'pass';
  }
): Promise<TestTrace<SnapshotFromSource<TSource>, EventFromSource<TSource>>> {
  const mode: TestMode =
    options.mode ??
    (fixture.formatVersion === 2 ? fixture.mode : undefined) ??
    'pure';
  const recordedOutcomes = (
    fixture.formatVersion === 2 ? fromPortableValue(fixture.outcomes ?? []) : []
  ) as readonly TestOutcomeRecord[];
  const outcomeRegistry = new PropertyOutcomeRegistry();
  // Sources the fixture replays explicitly through `outcome` commands must not
  // also be pre-seeded at start: that would provide each outcome twice and
  // interleave them at the wrong steps.
  const commandedSrcs = new Set(
    normalizeFixtureTimeline(fixture).flatMap((entry) =>
      entry.command.type === 'outcome' ? [entry.command.src] : []
    )
  );
  const seededOutcomes = recordedOutcomes.filter(
    (record) => !commandedSrcs.has(record.src)
  );
  const providedActors: Record<string, ActorLogic<any, any, any>> = {
    ...options.actors
  };
  // Every source the recorded run stubbed is stubbed again, including ones
  // that never resolved: a real actor in their place would change the run.
  const stubbedSources = [
    ...new Set([
      ...(fixture.formatVersion === 2 ? (fixture.stubs ?? []) : []),
      ...recordedOutcomes.map((record) => record.src)
    ])
  ];
  if (mode === 'executed') {
    for (const src of stubbedSources) {
      providedActors[src] ??= createOutcomeStub(src);
    }
  }
  const logic = Object.keys(providedActors).length
    ? provideActors(source as ActorLogic<any, any, any>, providedActors)
    : (source as ActorLogic<any, any, any>);
  const identity = logic as { id?: string; version?: string };
  if (fixture.machine?.id && fixture.machine.id !== identity.id) {
    throw new Error(
      `Property replay fixture targets machine "${fixture.machine.id}", received "${identity.id ?? '(anonymous)'}"`
    );
  }
  if (
    fixture.machine?.version &&
    fixture.machine.version !== identity.version
  ) {
    throw new Error(
      `Property replay fixture targets machine version "${fixture.machine.version}", received "${identity.version ?? '(unversioned)'}"`
    );
  }
  const startingSnapshot =
    fixture.start.type === 'snapshot'
      ? options.restoreSnapshot?.(fixture.start.snapshot)
      : undefined;
  if (fixture.start.type === 'snapshot' && !startingSnapshot) {
    throw new Error(
      'Property replay fixture contains a snapshot but no restoreSnapshot function was provided'
    );
  }
  const coverage = createTestCoverage(logic);
  coverage.runs = 1;
  const serializedStartingSnapshot =
    fixture.start.type === 'snapshot' ? fixture.start.snapshot : undefined;
  const runner = new PropertyScenarioRunner(
    logic as ActorLogic<
      SnapshotFromSource<TSource>,
      EventFromSource<TSource>,
      unknown
    >,
    fixture.start.type === 'input' ? fixture.start.input : undefined,
    startingSnapshot,
    fixture.start.type === 'snapshot'
      ? () => serializedStartingSnapshot
      : undefined,
    [],
    undefined,
    options.sut,
    options.states,
    options.reference,
    options.invariant,
    options.temporal ?? [],
    new Map(),
    coverage,
    mode === 'executed'
      ? {
          mode,
          registry: outcomeRegistry,
          seededOutcomes,
          stubbedSources
        }
      : undefined
  );
  runner.setFormatSnapshot(options.formatSnapshot);
  if (fixture.formatVersion === 2 && fixture.seed !== undefined) {
    runner.setRunSeed(fixture.seed);
  }
  if (fixture.formatVersion === 2 && fixture.roundOrder === 'sent') {
    runner.setRoundOrder('sent');
  }
  const timeline = normalizeFixtureTimeline(fixture);
  const receivedInputs =
    fixture.formatVersion === 2 ? fixture.receiveInputTypes : undefined;
  const hasReceivedOutputs =
    receivedInputs !== undefined ||
    timeline.some(
      ({ command }) =>
        command.type === 'receive' ||
        (command.type === 'event' && command.origin === 'receive')
    );
  if (hasReceivedOutputs) {
    runner.setReceiveInputs(
      receivedInputs ??
        timeline.flatMap(({ command }) =>
          command.type === 'event' && command.origin !== 'receive'
            ? [command.event.type]
            : []
        )
    );
  }
  const failedAt = fixture.failedAt;
  try {
    // `start()` creates the reference/SUT/test-model sessions one after the
    // other, so it must run inside the disposal boundary: a creator that
    // throws would otherwise leak the sessions created before it. `dispose()`
    // only touches the sessions that exist, so it is safe after a partial
    // start.
    await runner.start(hasReceivedOutputs ? 'replay' : undefined);
    assertReplayFixtureClockEvents(fixture);
    for (let index = 0; index < timeline.length; index++) {
      const command = fromPortableValue(timeline[index].command) as TestCommand<
        EventFromSource<TSource>
      >;
      if (command.type === 'event' && command.round !== undefined) {
        // The events of a concurrent round replay together.
        const round = [command];
        while (index + 1 < timeline.length) {
          const next = fromPortableValue(
            timeline[index + 1].command
          ) as TestCommand<EventFromSource<TSource>>;
          if (next.type !== 'event' || next.round !== command.round) break;
          round.push(next);
          index++;
        }
        await runner.replayRound(round);
      } else {
        await runner.replay(command);
      }
      if (failedAt !== undefined && runner.getStableStep() > failedAt) {
        // The recorded failure step has been replayed; anything after it was
        // never reached by the original run.
        break;
      }
    }
    await runner.checkReplayOutputs();
    runner.finish();
    if (options.expect === 'pass') {
      return runner.getTrace();
    }
    throw new ReplayNotReproducedError(failedAt ?? runner.getStableStep());
  } finally {
    await runner.dispose();
  }
}

function serializeSnapshot<TSnapshot extends Snapshot<unknown>>(
  snapshot: TSnapshot
): unknown {
  return 'toJSON' in snapshot && typeof snapshot.toJSON === 'function'
    ? snapshot.toJSON()
    : snapshot;
}

/**
 * Converts a trace to JSON-safe data, calling `toJSON()` on snapshots.
 *
 * @experimental
 */
export function serializeTestTrace<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
>(trace: TestTrace<TSnapshot, TEvent>): unknown {
  return {
    start:
      trace.start.type === 'snapshot'
        ? {
            type: 'snapshot',
            snapshot: serializeSnapshot(trace.start.snapshot)
          }
        : trace.start,
    initialSnapshot: serializeSnapshot(trace.initialSnapshot),
    initialTransitionIds: trace.initialTransitionIds,
    timeline: trace.timeline.map((entry) => ({
      kind: entry.kind,
      index: entry.index,
      previousSnapshot: serializeSnapshot(entry.previousSnapshot),
      snapshot: serializeSnapshot(entry.snapshot),
      effects: entry.effects,
      transitionIds: entry.transitionIds,
      ...(entry.kind === 'actorEvent'
        ? {
            source: entry.source,
            actorId: entry.actorId,
            event: entry.event
          }
        : {
            command: entry.command,
            observation: entry.observation,
            ...(entry.kind === 'event'
              ? {
                  activeStateIds: entry.activeStateIds,
                  ...(entry.sutSendFailed ? { sutSendFailed: true } : {}),
                  ...(entry.sutRejected ? { sutRejected: true } : {})
                }
              : {})
          })
    })),
    finalSnapshot: serializeSnapshot(trace.finalSnapshot),
    finalObservation: trace.finalObservation
  };
}

/**
 * The default failure-trace projection: `{ value, context }` for machine
 * snapshots, plus `status`, `output`, `error`, and `tags` when they carry
 * information. Other snapshots are printed without their runtime bookkeeping.
 * @experimental
 */
export function defaultFormatSnapshot(snapshot: Snapshot<unknown>): unknown {
  const json = serializeSnapshot(snapshot);
  if (!json || typeof json !== 'object') {
    return json;
  }
  const {
    value,
    context,
    status,
    output,
    error,
    tags,
    _nextTimerId: _timerId,
    timers: _timers,
    children: _children,
    historyValue: _historyValue,
    sessionId: _sessionId,
    ...rest
  } = json as Record<string, unknown>;
  const hasValue = 'value' in (json as object);
  const projected: Record<string, unknown> = hasValue
    ? { value, context }
    : { ...rest, ...(context === undefined ? {} : { context }) };
  if (hasValue) {
    if (status !== undefined && status !== 'active') {
      projected.status = status;
    }
  } else if (status !== undefined) {
    projected.status = status;
  }
  if (output !== undefined) {
    projected.output = output;
  }
  if (error !== undefined) {
    projected.error = error;
  }
  if (Array.isArray(tags) ? tags.length > 0 : tags !== undefined) {
    projected.tags = tags;
  }
  return projected;
}

function stringifyForTrace(value: unknown): string {
  try {
    const json = JSON.stringify(value, (_key, nested: unknown) =>
      nested instanceof Error
        ? { name: nested.name, message: nested.message }
        : typeof nested === 'bigint'
          ? `${nested}n`
          : nested
    );
    return json === undefined ? String(value) : json;
  } catch {
    return String(value);
  }
}

function formatEventForTrace(event: EventObject): string {
  // `sessionId` names one incarnation of an invoked actor; it differs on
  // every run, so it is noise in a message meant to be compared.
  const {
    type,
    sessionId: _sessionId,
    ...payload
  } = event as EventObject & Record<string, unknown>;
  if (type === 'xstate.timer') {
    // The scheduler's delivery event names the timer by its id, sequence
    // number or (for a built-in timer) its event.
    const timer = payload as { id?: string; seq?: number; event?: EventObject };
    if (typeof timer.id === 'string') {
      return timer.id;
    }
    if (timer.event) {
      return formatEventForTrace(timer.event);
    }
  }
  return Object.keys(payload).length
    ? `${type} ${stringifyForTrace(payload)}`
    : type;
}

function getEventOrigin(
  event: EventObject,
  fallback: string
): 'timer' | 'outcome' | string {
  if (event.type === 'xstate.after' || event.type === 'xstate.timer') {
    return 'timer';
  }
  if (
    event.type === 'xstate.done.actor' ||
    event.type === 'xstate.error.actor'
  ) {
    return 'outcome';
  }
  return fallback;
}

/**
 * Renders a trace as the human-readable text used in failure messages: one
 * line per step, `N. <origin> <event> -> <state>`, where `<state>` is the
 * snapshot projected through `formatSnapshot`. In executed mode, the events
 * the tested actor then processed on its own follow their step as `↳` lines;
 * child actors' own transitions are left out.
 * @experimental
 */
export function formatTestTrace<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
>(
  trace: TestTrace<TSnapshot, TEvent>,
  options: TestFailureFormatOptions<TSnapshot> = {}
): string {
  const format = (snapshot: TSnapshot): string =>
    stringifyForTrace(
      (options.formatSnapshot ?? defaultFormatSnapshot)(snapshot)
    );
  const lines = [`start ${format(trace.initialSnapshot)}`];
  const pushObservation = (observation: TestObservation | undefined) => {
    for (const [name, compared] of [
      ['reference', observation?.reference],
      ['sut', observation?.sut]
    ] as const) {
      if (!compared || defaultEquivalent(compared.model, compared.observed)) {
        continue;
      }
      lines.push(
        `   ${name} diverged`,
        `     model:    ${stringifyForTrace(compared.model)}`,
        `     observed: ${stringifyForTrace(compared.observed)}`
      );
    }
  };
  let step = 0;
  for (const entry of trace.timeline) {
    if (entry.kind === 'actorEvent') {
      if (entry.source === 'root') {
        lines.push(
          `   ↳ ${getEventOrigin(entry.event, 'actor')} ${formatEventForTrace(
            entry.event
          )} -> ${format(entry.snapshot)}`
        );
      }
      continue;
    }
    step++;
    if (entry.kind === 'event') {
      const { command } = entry;
      const origin = getEventOrigin(
        command.event,
        command.origin === 'frontier' ? 'prefix' : command.origin
      );
      const eventLabel = formatEventForTrace(command.event);
      const sendFailure = entry.sutSendFailed ? ' (SUT send failed)' : '';
      const roundLabel =
        command.round !== undefined ? ` [round ${command.round + 1}]` : '';
      const offModel = command.offModel
        ? entry.sutRejected
          ? ' (off-model, SUT rejected)'
          : ' (off-model)'
        : '';
      lines.push(
        `${step}. ${origin} ${eventLabel}${offModel}${sendFailure}${roundLabel} -> ${format(
          entry.snapshot
        )}`
      );
    } else {
      const { command } = entry;
      switch (command.type) {
        case 'advance':
          lines.push(
            `${step}. timer advance ${command.milliseconds}ms -> ${format(
              entry.snapshot
            )}`
          );
          break;
        case 'outcome':
          lines.push(
            `${step}. outcome ${command.src} ${stringifyForTrace(
              command.outcome
            )} -> ${format(entry.snapshot)}`
          );
          break;
        case 'receive':
          lines.push(
            `${step}. SUT receive failed -> ${format(entry.snapshot)}`
          );
          break;
        case 'checkpoint':
          lines.push(
            `${step}. checkpoint${
              command.label === undefined ? '' : ` ${command.label}`
            }`
          );
          break;
        default:
          lines.push(`${step}. stop -> ${format(entry.snapshot)}`);
      }
    }
    if (entry.pendingActors?.length) {
      lines.push(`   pending actors: ${entry.pendingActors.join(', ')}`);
    }
    pushObservation(entry.observation);
  }
  return lines.join('\n');
}

/**
 * The `stateMatcher` for models built from bare logic: `'*'` matches every
 * snapshot; on a state machine snapshot, `'#id'` matches when the state node
 * with that id is active and any other key matches through
 * `snapshot.matches(key)`. Node ids are compared rather than node objects, so
 * snapshots of a `machine.provide()`d copy match too.
 */
function matchesStateKey(snapshot: Snapshot<unknown>, stateKey: string) {
  if (stateKey === '*') {
    return true;
  }
  const machineSnapshot = snapshot as {
    nodes?: readonly { id: string }[];
    matches?: (stateValue: string) => boolean;
  };
  if (stateKey.startsWith('#')) {
    const id = stateKey.slice(1);
    return !!machineSnapshot.nodes?.some((node) => node.id === id);
  }
  if (typeof machineSnapshot.matches !== 'function') {
    return false;
  }
  try {
    return machineSnapshot.matches(stateKey);
  } catch {
    return false;
  }
}
