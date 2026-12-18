import * as fc from 'fast-check';
import type {
  TestActorOutcome,
  PropertyGeneratorKind,
  PropertyRoundItem,
  PropertyScenarioRunner,
  TestAdapter,
  TestAdapterRequest,
  TestAdapterResult
} from './engine/index.ts';
import type { EventObject, Snapshot } from 'xstate';
import { withCurrentScheduler } from './scheduler.ts';

/** @experimental */
export interface FastCheckGeneratorKind extends PropertyGeneratorKind {
  readonly generator: fc.Arbitrary<this['target']>;
}

/** @experimental */
export interface FastCheckSchedulerOptions {
  /**
   * Wraps every task release, for integrations that need their own batching
   * (React's `act`, for example).
   */
  readonly act?: (task: () => Promise<void>) => Promise<void>;
}

/**
 * A replayable summary of the ordering a scheduled run took.
 *
 * @experimental
 */
export interface FastCheckSchedulerReport {
  /** Task ids in the order the scheduler released them. */
  readonly ordering: readonly number[];
  readonly tasks: readonly {
    readonly taskId: number;
    readonly label: string;
    readonly schedulingType: 'promise' | 'function' | 'sequence';
    readonly status: 'resolved' | 'rejected' | 'pending';
  }[];
}

/** @experimental */
export interface FastCheckAdapterOptions extends Omit<
  fc.Parameters<unknown>,
  'examples'
> {
  readonly maxCommands?: number;
  readonly replayPath?: string;
  /**
   * Explores promise resolution orders with `fc.scheduler()`. Wrap the system
   * under test with `withScheduledSut` (and a reference oracle with
   * `withScheduledReference`) so its async boundaries are scheduled too.
   */
  readonly scheduler?: boolean | FastCheckSchedulerOptions;
}

function normalizeSchedulerOptions(
  scheduler: boolean | FastCheckSchedulerOptions | undefined
): FastCheckSchedulerOptions | undefined {
  if (!scheduler) {
    return undefined;
  }
  return scheduler === true ? {} : scheduler;
}

function summarizeSchedulerReport(
  scheduler: fc.Scheduler
): FastCheckSchedulerReport {
  const tasks = scheduler.report().map((item) => ({
    taskId: item.taskId,
    label: item.label,
    schedulingType: item.schedulingType,
    status: item.status
  }));
  return {
    ordering: tasks
      .filter(({ status }) => status !== 'pending')
      .map(({ taskId }) => taskId),
    tasks
  };
}

/**
 * `fc.oneof` only accepts integer weights, so relative weights are rescaled by
 * the smallest one before rounding. Ratios are preserved up to rounding, and
 * every entry keeps a weight of at least 1 so no case becomes ungeneratable.
 */
function toIntegerWeights<T>(
  weighted: readonly { arbitrary: T; weight: number }[]
): { arbitrary: T; weight: number }[] {
  const smallest = Math.min(...weighted.map(({ weight }) => weight));
  return weighted.map(({ arbitrary, weight }) => ({
    arbitrary,
    weight: Math.min(
      MAXIMUM_INTEGER_WEIGHT,
      Math.max(1, Math.round(weight / smallest))
    )
  }));
}

/** Keeps rescaled weights well inside safe-integer arithmetic. */
const MAXIMUM_INTEGER_WEIGHT = 1_000_000;

/**
 * Extracts the `replayPath` that fast-check embeds in a `fc.commands`
 * counterexample so a failing run can be replayed deterministically.
 *
 * fast-check exposes no typed accessor for this: `CommandsArbitrary` builds a
 * `CommandsIterable` whose `metadataForReplay()` returns the
 * `replayPath="<path>"` fragment, and whose `toString()` appends that fragment
 * inside a trailing `/* ... *\/` comment. Neither member is declared in
 * `fast-check`'s public typings (checked against fast-check 4.9.0), so this
 * helper is the single place that depends on that shape. It prefers
 * `metadataForReplay()` and falls back to parsing `toString()`.
 *
 * @experimental
 */
export function extractReplayPath(counterexample: unknown): string | undefined {
  if (counterexample === null || counterexample === undefined) {
    return undefined;
  }
  const candidate = counterexample as {
    metadataForReplay?: unknown;
    toString?: unknown;
  };
  if (typeof candidate.metadataForReplay === 'function') {
    const metadata = (candidate.metadataForReplay as () => unknown)();
    const fromMetadata = parseReplayPathMetadata(metadata);
    if (fromMetadata !== undefined) {
      return fromMetadata;
    }
  }
  if (typeof candidate.toString === 'function') {
    return parseReplayPathMetadata(
      (candidate.toString as () => string).call(counterexample)
    );
  }
  return undefined;
}

function parseReplayPathMetadata(metadata: unknown): string | undefined {
  if (typeof metadata !== 'string') {
    return undefined;
  }
  const match = metadata.match(/replayPath="([^"]*)"/);
  if (!match) {
    return undefined;
  }
  return match[1];
}

class EventPropertyCommand<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> implements fc.AsyncCommand<
  PropertyScenarioRunner<TSnapshot, TEvent>,
  undefined,
  false
> {
  public constructor(
    public readonly type: string,
    public readonly generated: unknown,
    public readonly caseId: string
  ) {}

  public check(
    runner: Readonly<PropertyScenarioRunner<TSnapshot, TEvent>>
  ): boolean {
    return runner.canRunGenerated(this.type, this.generated, this.caseId);
  }

  public async run(
    runner: PropertyScenarioRunner<TSnapshot, TEvent>
  ): Promise<void> {
    await runner.runGenerated(this.type, this.generated, this.caseId);
  }

  public toString(): string {
    return `${this.type}(${JSON.stringify(this.generated)})`;
  }
}

class RoundPropertyCommand<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> implements fc.AsyncCommand<
  PropertyScenarioRunner<TSnapshot, TEvent>,
  undefined,
  false
> {
  public constructor(public readonly items: readonly PropertyRoundItem[]) {}

  public check(
    runner: Readonly<PropertyScenarioRunner<TSnapshot, TEvent>>
  ): boolean {
    return runner.canRunRound(this.items);
  }

  public async run(
    runner: PropertyScenarioRunner<TSnapshot, TEvent>
  ): Promise<void> {
    await runner.runRound(this.items);
  }

  public toString(): string {
    return `[${this.items
      .map(({ type, generated }) => `${type}(${JSON.stringify(generated)})`)
      .join(' | ')}]`;
  }
}

class AdvancePropertyCommand<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> implements fc.AsyncCommand<
  PropertyScenarioRunner<TSnapshot, TEvent>,
  undefined,
  false
> {
  public constructor(public readonly milliseconds: number) {}

  public check(runner: PropertyScenarioRunner<TSnapshot, TEvent>): boolean {
    return runner.canRunCommand(runner.getSnapshot().status === 'active');
  }

  public async run(
    runner: PropertyScenarioRunner<TSnapshot, TEvent>
  ): Promise<void> {
    await runner.advance(this.milliseconds);
  }

  public toString(): string {
    return `advance(${this.milliseconds})`;
  }
}

class CheckpointPropertyCommand<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> implements fc.AsyncCommand<
  PropertyScenarioRunner<TSnapshot, TEvent>,
  undefined,
  false
> {
  public constructor(public readonly label?: string) {}

  public check(runner: PropertyScenarioRunner<TSnapshot, TEvent>): boolean {
    return runner.canRunCommand(true);
  }

  public async run(
    runner: PropertyScenarioRunner<TSnapshot, TEvent>
  ): Promise<void> {
    await runner.checkpoint(this.label);
  }

  public toString(): string {
    return `checkpoint(${JSON.stringify(this.label)})`;
  }
}

class StopPropertyCommand<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> implements fc.AsyncCommand<
  PropertyScenarioRunner<TSnapshot, TEvent>,
  undefined,
  false
> {
  public check(runner: PropertyScenarioRunner<TSnapshot, TEvent>): boolean {
    return runner.canRunCommand(runner.getSnapshot().status === 'active');
  }

  public async run(
    runner: PropertyScenarioRunner<TSnapshot, TEvent>
  ): Promise<void> {
    await runner.stop();
  }

  public toString(): string {
    return 'stop()';
  }
}

class OutcomePropertyCommand<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> implements fc.AsyncCommand<
  PropertyScenarioRunner<TSnapshot, TEvent>,
  undefined,
  false
> {
  public constructor(
    public readonly src: string,
    public readonly outcome: TestActorOutcome
  ) {}

  public check(runner: PropertyScenarioRunner<TSnapshot, TEvent>): boolean {
    return runner.canRunOutcome();
  }

  public async run(
    runner: PropertyScenarioRunner<TSnapshot, TEvent>
  ): Promise<void> {
    await runner.outcome(this.src, this.outcome);
  }

  public toString(): string {
    return `outcome(${JSON.stringify(this.src)}, ${JSON.stringify(this.outcome)})`;
  }
}

class FastCheckAdapter implements TestAdapter<FastCheckGeneratorKind> {
  public readonly kind?: FastCheckGeneratorKind;

  public constructor(private readonly options: FastCheckAdapterOptions) {}

  public async run<
    TSnapshot extends Snapshot<unknown>,
    TEvent extends EventObject
  >(
    request: TestAdapterRequest<TSnapshot, TEvent>
  ): Promise<TestAdapterResult> {
    type PropertyCommandArbitrary = fc.Arbitrary<
      fc.AsyncCommand<
        PropertyScenarioRunner<TSnapshot, TEvent>,
        undefined,
        false
      >
    >;
    const weighted: {
      arbitrary: PropertyCommandArbitrary;
      weight: number;
    }[] = request.events.map(({ type, caseId, generator, weight }) => ({
      arbitrary: (generator as fc.Arbitrary<unknown>).map(
        (generated) => new EventPropertyCommand(type, generated, caseId)
      ),
      weight
    }));
    const concurrency = request.concurrency ?? 1;
    if (concurrency > 1 && request.events.length) {
      // Each event pick becomes a round of 1..concurrency events; a round of
      // one is an ordinary step.
      const items = request.events.map(
        ({ type, caseId, generator, weight }) => ({
          arbitrary: (generator as fc.Arbitrary<unknown>).map(
            (generated): PropertyRoundItem => ({ type, generated, caseId })
          ),
          weight
        })
      );
      const item = fc.oneof(
        ...(toIntegerWeights(items) as [
          { arbitrary: fc.Arbitrary<PropertyRoundItem>; weight: number },
          ...{ arbitrary: fc.Arbitrary<PropertyRoundItem>; weight: number }[]
        ])
      );
      const totalWeight = weighted.reduce((sum, { weight }) => sum + weight, 0);
      weighted.length = 0;
      weighted.push({
        arbitrary: fc
          .array(item, { minLength: 1, maxLength: concurrency })
          .map((round) =>
            round.length === 1
              ? new EventPropertyCommand<TSnapshot, TEvent>(
                  round[0].type,
                  round[0].generated,
                  round[0].caseId
                )
              : new RoundPropertyCommand<TSnapshot, TEvent>(round)
          ),
        weight: totalWeight
      });
    }
    for (const command of request.commands) {
      if (command.type === 'advance') {
        weighted.push({
          arbitrary: (command.generator as fc.Arbitrary<number>).map(
            (milliseconds) => new AdvancePropertyCommand(milliseconds)
          ),
          weight: command.weight
        });
      } else if (command.type === 'outcome') {
        const src = command.src!;
        weighted.push({
          arbitrary: (command.generator as fc.Arbitrary<TestActorOutcome>).map(
            (outcome) => new OutcomePropertyCommand(src, outcome)
          ),
          weight: command.weight
        });
      } else if (command.type === 'checkpoint') {
        weighted.push({
          arbitrary: (
            command.generator as fc.Arbitrary<{ readonly label?: string }>
          ).map((value) => new CheckpointPropertyCommand(value.label)),
          weight: command.weight
        });
      } else {
        weighted.push({
          arbitrary: (
            command.generator as fc.Arbitrary<Record<string, never>>
          ).map(() => new StopPropertyCommand()),
          weight: command.weight
        });
      }
    }
    if (!weighted.length) {
      throw new Error(
        'Property tests require at least one event or command generator. Generators are derived only from runtime schemas in `schemas.events`: event types declared with a type-only `types<...>()` schema, or with no schema, are skipped, so configure them in `events`.'
      );
    }
    // `fc.commands` samples uniformly across the arbitraries it is given, so
    // weights are applied by collapsing them into a single weighted
    // `fc.oneof`. The unweighted array path is kept so existing seeds keep
    // reproducing the same sequences.
    const commands: PropertyCommandArbitrary[] = weighted.every(
      ({ weight }) => weight === 1
    )
      ? weighted.map(({ arbitrary }) => arbitrary)
      : [
          fc.oneof(
            ...(toIntegerWeights(weighted) as [
              { arbitrary: PropertyCommandArbitrary; weight: number },
              ...{ arbitrary: PropertyCommandArbitrary; weight: number }[]
            ])
          )
        ];
    const commandSequence = fc.commands<
      PropertyScenarioRunner<TSnapshot, TEvent>,
      undefined,
      false
    >(commands, {
      maxCommands: this.options.maxCommands,
      // Without an explicit `size`, fast-check derives the sequence length
      // from its default size and never reaches a `maxCommands` above ~10.
      ...(this.options.maxCommands === undefined ? {} : { size: 'max' }),
      replayPath: this.options.replayPath
    });
    let schedulerReport: FastCheckSchedulerReport | undefined;
    const runCommands = async (
      generated: Iterable<
        fc.AsyncCommand<
          PropertyScenarioRunner<TSnapshot, TEvent>,
          undefined,
          false
        >
      >,
      scheduler: fc.Scheduler | undefined,
      runSeed: number
    ) => {
      const runner = request.createRunner();
      // Carried in the counterexample, so `seed`/`path` replay restores it.
      runner.setRunSeed(runSeed);
      const scenario = async () => {
        try {
          await runner.start('live');
          if (runner.hasSutReceiver()) {
            // A runtime command may release the pending output. Defer blocking
            // receives until the generated commands have had a chance to run.
            const waitBeforeCommands = request.commands.length === 0;
            for (const command of generated) {
              await runner.receiveBeforeInput(waitBeforeCommands);
              if (command.check(runner)) {
                await command.run(runner, undefined);
              }
            }
            await runner.receiveBeforeInput();
          } else {
            await fc.asyncModelRun(
              () => ({ model: runner, real: undefined }),
              generated
            );
          }
          runner.finish();
        } finally {
          await runner.dispose();
        }
      };
      if (!scheduler) {
        await scenario();
        return;
      }
      // The command sequence is not handed to `fc.scheduledModelRun`: that
      // wraps every command in `scheduler.scheduleSequence`, and a sequence
      // item blocks the scheduler until it settles, so a command that awaits a
      // scheduled SUT call deadlocks. Driving the whole scenario — start,
      // commands, and disposal — with `waitFor` releases exactly the tasks the
      // run needs, in the order the generated scheduler chose.
      const finished = scenario();
      try {
        await scheduler.waitFor(finished);
      } finally {
        await scheduler.waitIdle();
      }
    };
    const schedulerOptions = normalizeSchedulerOptions(this.options.scheduler);
    // The per-run seed for `sut.create()`. Generated last, so it doesn't change
    // the commands or schedule a seed produces, and never shrunk, so a shrunk
    // counterexample keeps the nondeterminism it failed with.
    const runSeedArbitrary = fc.noShrink(
      fc.integer({ min: 0, max: 0xffffffff })
    );
    const property = schedulerOptions
      ? fc.asyncProperty(
          commandSequence,
          fc.scheduler(
            schedulerOptions.act ? { act: schedulerOptions.act } : undefined
          ),
          runSeedArbitrary,
          async (generated, scheduler, runSeed) =>
            withCurrentScheduler(scheduler, async () => {
              try {
                await runCommands(generated, scheduler, runSeed);
              } catch (error) {
                // Only a failing run's schedule is worth reporting; capturing
                // in `finally` would overwrite it with the last run fast-check
                // executed, which may be a passing shrink candidate.
                schedulerReport = summarizeSchedulerReport(scheduler);
                throw error;
              }
            })
        )
      : fc.asyncProperty(
          commandSequence,
          runSeedArbitrary,
          async (generated, runSeed) =>
            runCommands(generated, undefined, runSeed)
        );
    const {
      maxCommands: _,
      replayPath: __,
      scheduler: ___,
      ...parameters
    } = this.options;
    if (request.runBudget !== undefined) {
      parameters.numRuns = request.runBudget;
    }
    if (request.runOffset && parameters.seed !== undefined) {
      // Offsetting a fixed seed keeps successive batches of one campaign from
      // replaying the same sequences.
      parameters.seed += request.runOffset;
    }
    const result = await fc.check(
      property as fc.IAsyncProperty<unknown[]>,
      parameters as fc.Parameters<unknown[]>
    );
    // `fc.check` returns the run details instead of reporting them, so the
    // reporters are called here, once per adapter run.
    if (this.options.asyncReporter) {
      await this.options.asyncReporter(result as fc.RunDetails<unknown>);
    } else if (this.options.reporter) {
      this.options.reporter(result as fc.RunDetails<unknown>);
    }
    // `verbose` is a boolean or a `VerbosityLevel`; `true` is level 1.
    const report =
      result.failed && Number(this.options.verbose ?? 0) >= 1
        ? fc.defaultReportMessage(result)
        : undefined;

    const configuredRuns = result.runConfiguration.numRuns ?? 100;
    const truncationReasons: string[] = [];
    if (result.interrupted) {
      truncationReasons.push('adapter run interrupted');
    }
    if (result.failed && result.numRuns < configuredRuns) {
      truncationReasons.push(
        result.errorInstance
          ? 'counterexample found before configured runs completed'
          : 'precondition skips exhausted before configured runs completed'
      );
    }
    const exploration = {
      configuredRuns,
      maximumSequenceLength: this.options.maxCommands ?? null,
      engine: 'fast-check',
      seed: result.seed,
      path: result.counterexamplePath ?? undefined,
      truncated: truncationReasons.length > 0,
      truncationReasons
    };

    if (!result.failed) {
      return { runs: result.numRuns, exploration };
    }

    return {
      runs: result.numRuns,
      exploration,
      ...(report ? { report } : {}),
      error:
        result.errorInstance ??
        new Error(
          result.interrupted
            ? 'FastCheck property run was interrupted'
            : 'FastCheck property run exhausted its precondition skips'
        ),
      replay: {
        engine: 'fast-check',
        seed: result.seed,
        path: result.counterexamplePath ?? undefined,
        replayPath: extractReplayPath(result.counterexample?.[0]),
        numShrinks: result.numShrinks,
        ...(schedulerReport ? { data: { scheduler: schedulerReport } } : {})
      }
    };
  }
}

/** @experimental */
export function fastCheckAdapter(
  options: FastCheckAdapterOptions = {}
): TestAdapter<FastCheckGeneratorKind> {
  return new FastCheckAdapter(options);
}
