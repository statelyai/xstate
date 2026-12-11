import * as fc from 'fast-check';
import { Effect, Fiber, ManagedRuntime } from 'effect';
import * as TestClock from 'effect/testing/TestClock';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMachine, types } from 'xstate';
import {
  getCurrentScheduler,
  ModelTestFailureError,
  propertyTest,
  replayTest,
  withScheduledSut
} from '../src/index.ts';
import { testPaths } from '../src/paths.ts';

// The model: edits are saved once no edit has happened for one second.
const autosaveMachine = createMachine({
  schemas: {
    context: types<{ edits: number; saved: number }>(),
    events: { EDIT: types<{}>() }
  },
  context: { edits: 0, saved: 0 },
  initial: 'clean',
  states: {
    clean: {
      on: {
        EDIT: ({ context }) => ({
          target: 'dirty',
          context: { ...context, edits: context.edits + 1 }
        })
      }
    },
    dirty: {
      on: {
        EDIT: ({ context }) => ({
          target: 'dirty',
          reenter: true,
          context: { ...context, edits: context.edits + 1 }
        })
      },
      after: {
        1000: ({ context }) => ({
          target: 'clean',
          context: { ...context, saved: context.edits }
        })
      }
    }
  }
});

const projectModel = (snapshot: {
  context: { edits: number; saved: number };
}) => snapshot.context;

/**
 * The system under test uses the global `setTimeout` directly, with no clock
 * injected: the deterministic runtime decides what time it is.
 */
class Autosave {
  edits = 0;
  saved = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private readonly bug?: 'no-debounce') {}
  edit() {
    this.edits++;
    if (this.bug !== 'no-debounce') clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.saved = this.edits;
    }, 1000);
  }
  read() {
    return { edits: this.edits, saved: this.saved };
  }
}

const edits = { EDIT: fc.constant({}) };
const advance = fc.integer({ min: 100, max: 1500 });

async function failureOf(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    return error as ModelTestFailureError<any, any>;
  }
  throw new Error('expected the campaign to fail');
}

describe('deterministic simulation runtimes', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('Vitest fake timers', () => {
    const sutFor = (bug?: 'no-debounce') => ({
      create: () => {
        vi.useFakeTimers();
        const app = new Autosave(bug);
        return {
          send: () => app.edit(),
          read: () => app.read(),
          advance: (ms: number) => {
            vi.advanceTimersByTime(ms);
            return [];
          },
          dispose: () => {
            vi.useRealTimers();
          }
        };
      },
      projectModel
    });

    it('moves the SUT clock with the model clock in executed mode', async () => {
      await propertyTest(autosaveMachine, {
        mode: 'executed',
        seed: 1,
        numRuns: 50,
        events: edits,
        commands: { advance },
        sut: sutFor()
      });
    });

    it('walks the delayed transition with testPaths()', async () => {
      const result = await testPaths(autosaveMachine, {
        mode: 'executed',
        pathGenerator: 'simple',
        stopWhen: (snapshot) => snapshot.context.edits >= 2,
        sut: sutFor()
      });
      expect(result.coverage.sutComparisons).toBeGreaterThan(0);
    });

    it('finds a missing debounce', async () => {
      const failure = await failureOf(
        propertyTest(autosaveMachine, {
          mode: 'executed',
          seed: 1,
          numRuns: 200,
          events: edits,
          commands: { advance },
          sut: sutFor('no-debounce')
        })
      );
      expect(failure).toBeInstanceOf(ModelTestFailureError);
      expect(failure.message).toMatch(/diverged|differ/);
    });
  });

  describe('fast-check scheduler', () => {
    it('reorders the SUT’s async work alongside the model', async () => {
      const counterMachine = createMachine({
        schemas: {
          context: types<{ count: number }>(),
          events: { INC: types<{}>() }
        },
        context: { count: 0 },
        on: {
          INC: ({ context }) => ({ context: { count: context.count + 1 } })
        }
      });
      const failure = await failureOf(
        propertyTest(counterMachine, {
          seed: 3,
          numRuns: 100,
          scheduler: true,
          events: { INC: fc.constant({}) },
          sut: withScheduledSut({
            create: () => {
              const scheduler = getCurrentScheduler()!;
              let count = 0;
              return {
                send: () => {
                  // read, then write later: a lost update when two overlap
                  const seen = count;
                  void scheduler
                    .schedule(Promise.resolve(), 'commit')
                    .then(() => {
                      count = seen + 1;
                    });
                },
                read: () => count
              };
            },
            projectModel: (snapshot) => snapshot.context.count
          })
        })
      );
      expect(failure).toBeInstanceOf(ModelTestFailureError);
      expect(failure.replay?.data).toMatchObject({
        scheduler: expect.anything()
      });
    });
  });

  describe('Effect TestClock', () => {
    const sutFor = (bug?: 'no-debounce') => ({
      create: () => {
        const runtime = ManagedRuntime.make(TestClock.layer());
        const state = { edits: 0, saved: 0 };
        let pending: Fiber.Fiber<void> | undefined;
        return {
          send: () =>
            runtime.runPromise(
              Effect.gen(function* () {
                state.edits++;
                if (pending && bug !== 'no-debounce') {
                  yield* Fiber.interrupt(pending);
                }
                pending = yield* Effect.forkDetach(
                  Effect.sleep('1 second').pipe(
                    Effect.andThen(
                      Effect.sync(() => {
                        state.saved = state.edits;
                      })
                    )
                  )
                );
              })
            ),
          read: () => ({ ...state }),
          advance: async (ms: number) => {
            await runtime.runPromise(TestClock.adjust(ms));
            return [];
          },
          dispose: () => runtime.dispose()
        };
      },
      projectModel
    });

    it('moves TestClock with the model clock', async () => {
      await propertyTest(autosaveMachine, {
        mode: 'executed',
        seed: 1,
        numRuns: 30,
        events: edits,
        commands: { advance },
        sut: sutFor()
      });
    });

    it('finds a missing debounce', async () => {
      const failure = await failureOf(
        propertyTest(autosaveMachine, {
          mode: 'executed',
          seed: 1,
          numRuns: 200,
          events: edits,
          commands: { advance },
          sut: sutFor('no-debounce')
        })
      );
      expect(failure).toBeInstanceOf(ModelTestFailureError);
    });
  });

  describe('per-run seeds', () => {
    // A stand-in for a runtime's seeded random number generator.
    const mulberry32 = (seed: number) => () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const seeds: number[] = [];
    // Sometimes, by the runtime's seeded randomness, forgets to cancel the
    // pending save.
    const flakySut = {
      create: ({ seed }: { seed: number }) => {
        seeds.push(seed);
        vi.useFakeTimers();
        const random = mulberry32(seed);
        let edits = 0;
        let saved = 0;
        let timer: ReturnType<typeof setTimeout> | undefined;
        return {
          send: () => {
            edits++;
            if (random() > 0.2) clearTimeout(timer);
            timer = setTimeout(() => {
              saved = edits;
            }, 1000);
          },
          read: () => ({ edits, saved }),
          advance: (ms: number) => {
            vi.advanceTimersByTime(ms);
            return [];
          },
          dispose: () => {
            vi.useRealTimers();
          }
        };
      },
      projectModel
    };

    it('gives each run a seed and replays a failure with the same one', async () => {
      seeds.length = 0;
      const failure = await failureOf(
        propertyTest(autosaveMachine, {
          mode: 'executed',
          seed: 5,
          numRuns: 300,
          events: edits,
          commands: { advance },
          sut: flakySut
        })
      );
      expect(failure).toBeInstanceOf(ModelTestFailureError);
      expect(new Set(seeds).size).toBeGreaterThan(1);
      const failingSeed = failure.fixture!.seed;
      expect(failingSeed).toEqual(expect.any(Number));

      for (let attempt = 0; attempt < 3; attempt++) {
        seeds.length = 0;
        await expect(
          replayTest(autosaveMachine, failure.fixture!, { sut: flakySut })
        ).rejects.toBeInstanceOf(ModelTestFailureError);
        expect(seeds).toEqual([failingSeed]);
      }
    });
  });
});
