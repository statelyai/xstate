import * as fc from 'fast-check';
import { Effect, Fiber, ManagedRuntime } from 'effect';
import * as TestClock from 'effect/testing/TestClock';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAsyncLogic, createMachine, types } from 'xstate';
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

  describe('review follow-ups', () => {
    it('keeps model and SUT in step when the SUT clock releases model work', async () => {
      // The model's invoked actor waits on the global timer, which the SUT
      // fakes; advancing the SUT's clock releases it.
      const wait = createAsyncLogic({
        run: async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 100));
          return 'loaded';
        }
      });
      const loader = createMachine({
        schemas: { events: { START: types<{}>() } },
        initial: 'idle',
        states: {
          idle: { on: { START: { target: 'loading' } } },
          loading: { invoke: { src: wait, onDone: { target: 'done' } } },
          done: {}
        }
      });
      await propertyTest(loader, {
        mode: 'executed',
        seed: 1,
        numRuns: 20,
        events: { START: fc.constant({}) },
        commands: { advance: fc.constant(100) },
        sut: {
          create: () => {
            vi.useFakeTimers();
            let state = 'idle';
            return {
              send: () => {
                if (state !== 'idle') return;
                state = 'loading';
                setTimeout(() => {
                  state = 'done';
                }, 100);
              },
              read: () => state,
              advance: async (ms: number) => {
                await vi.advanceTimersByTimeAsync(ms);
                return [];
              },
              dispose: () => {
                vi.useRealTimers();
              }
            };
          },
          projectModel: (snapshot) => snapshot.value
        }
      });
    });

    it('starts model timers mid-step at the model time that started them', async () => {
      // `after: 100` starts an actor that waits 100ms on the global (faked)
      // clock. One `advance(150)` must leave it loading: its wait is due at
      // 200, not at 100.
      const wait = createAsyncLogic({
        run: async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 100));
          return 'loaded';
        }
      });
      const loader = createMachine({
        schemas: { events: { START: types<{}>() } },
        initial: 'idle',
        states: {
          idle: { on: { START: { target: 'waiting' } } },
          waiting: { after: { 100: { target: 'loading' } } },
          loading: { invoke: { src: wait, onDone: { target: 'done' } } },
          done: {}
        }
      });
      await propertyTest(loader, {
        mode: 'executed',
        seed: 1,
        numRuns: 20,
        events: { START: fc.constant({}) },
        commands: { advance: fc.constantFrom(50, 150) },
        sut: {
          create: () => {
            vi.useFakeTimers();
            let state = 'idle';
            return {
              send: () => {
                if (state !== 'idle') return;
                state = 'waiting';
                setTimeout(() => {
                  state = 'loading';
                  setTimeout(() => {
                    state = 'done';
                  }, 100);
                }, 100);
              },
              read: () => state,
              advance: async (ms: number) => {
                await vi.advanceTimersByTimeAsync(ms);
                return [];
              },
              dispose: () => {
                vi.useRealTimers();
              }
            };
          },
          projectModel: (snapshot) => snapshot.value
        }
      });
    });

    it('starts model timers at the time the SUT clock released the work that started them', async () => {
      // START invokes an actor waiting 100ms on the global (faked) clock; its
      // completion enters `after: 100`. One `advance(150)` must leave both
      // waiting: the delayed transition is due at 200.
      const wait = createAsyncLogic({
        run: async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 100));
          return 'loaded';
        }
      });
      const loader = createMachine({
        schemas: { events: { START: types<{}>() } },
        initial: 'idle',
        states: {
          idle: { on: { START: { target: 'loading' } } },
          loading: { invoke: { src: wait, onDone: { target: 'waiting' } } },
          waiting: { after: { 100: { target: 'done' } } },
          done: {}
        }
      });
      await propertyTest(loader, {
        mode: 'executed',
        seed: 1,
        numRuns: 20,
        events: { START: fc.constant({}) },
        commands: { advance: fc.constantFrom(50, 150) },
        sut: {
          create: () => {
            vi.useFakeTimers();
            let state = 'idle';
            return {
              send: () => {
                if (state !== 'idle') return;
                state = 'loading';
                setTimeout(() => {
                  state = 'waiting';
                  setTimeout(() => {
                    state = 'done';
                  }, 100);
                }, 100);
              },
              read: () => state,
              advance: async (ms: number) => {
                await vi.advanceTimersByTimeAsync(ms);
                return [];
              },
              dispose: () => {
                vi.useRealTimers();
              }
            };
          },
          projectModel: (snapshot) => snapshot.value
        }
      });
    });

    it('reports an error thrown while advancing the SUT as a replayable failure', async () => {
      const sut = {
        create: () => {
          vi.useFakeTimers();
          const app = new Autosave();
          const original = app.edit.bind(app);
          app.edit = () => {
            original();
            setTimeout(() => {
              throw new Error('save callback failed');
            }, 1000);
          };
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
      };
      const failure = await failureOf(
        propertyTest(autosaveMachine, {
          mode: 'executed',
          seed: 1,
          numRuns: 50,
          events: edits,
          commands: { advance },
          sut
        })
      );
      expect(failure).toBeInstanceOf(ModelTestFailureError);
      expect(failure.message).toMatch(/SUT advance failed/);
      expect(failure.fixture).toBeDefined();
      await expect(
        replayTest(autosaveMachine, failure.fixture!, { sut })
      ).rejects.toThrow(/SUT advance failed/);
    });

    it('fails instead of losing clock sync when an advance needs too many segments', async () => {
      const wait = createAsyncLogic({
        run: async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 20_000));
          return 'loaded';
        }
      });
      const loader = createMachine({
        schemas: { events: { START: types<{}>() } },
        initial: 'idle',
        states: {
          idle: { on: { START: { target: 'loading' } } },
          loading: { invoke: { src: wait, onDone: { target: 'done' } } },
          done: {}
        }
      });
      const failure = await failureOf(
        propertyTest(loader, {
          mode: 'executed',
          seed: 1,
          numRuns: 5,
          events: { START: fc.constant({}) },
          commands: { advance: fc.constant(20_000) },
          sut: {
            create: () => {
              vi.useFakeTimers();
              let state = 'idle';
              return {
                send: () => {
                  if (state !== 'idle') return;
                  state = 'loading';
                  setTimeout(() => {
                    state = 'done';
                  }, 20_000);
                },
                read: () => state,
                advance: async (ms: number) => {
                  await vi.advanceTimersByTimeAsync(ms);
                  return [];
                },
                dispose: () => {
                  vi.useRealTimers();
                }
              };
            },
            projectModel: (snapshot) => snapshot.value
          }
        })
      );
      expect(failure).toBeInstanceOf(ModelTestFailureError);
      expect(failure.message).toMatch(/SUT advance failed/);
    }, 60_000);

    it('restores the run seed when replaying with fast-check seed and path', async () => {
      const mulberry32 = (seed: number) => () => {
        seed = (seed + 0x6d2b79f5) >>> 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const seeds: number[] = [];
      const sut = {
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
      const options = {
        mode: 'executed' as const,
        numRuns: 300,
        events: edits,
        commands: { advance },
        sut
      };
      const failure = await failureOf(
        propertyTest(autosaveMachine, { ...options, seed: 5 })
      );
      expect(failure).toBeInstanceOf(ModelTestFailureError);
      const failingSeed = failure.fixture!.seed;
      seeds.length = 0;
      const replayed = await failureOf(
        propertyTest(autosaveMachine, {
          ...options,
          seed: failure.replay!.seed,
          path: failure.replay!.path,
          replayPath: failure.replay!.replayPath
        })
      );
      expect(replayed).toBeInstanceOf(ModelTestFailureError);
      expect(seeds[0]).toBe(failingSeed);
    });

    it('times out a pending output while the SUT is on fake timers', async () => {
      const job = createMachine({
        schemas: { events: { START: types<{}>(), DONE: types<{}>() } },
        initial: 'idle',
        states: {
          idle: { on: { START: { target: 'running' } } },
          running: { on: { DONE: { target: 'idle' } } }
        }
      });
      const failure = await failureOf(
        propertyTest(job, {
          seed: 1,
          numRuns: 5,
          events: { START: fc.constant({}) },
          sut: {
            create: () => {
              vi.useFakeTimers();
              let resolve: ((event: { type: 'DONE' }) => void) | undefined;
              return {
                send: () => {
                  // Due on the frozen application clock, which nothing advances.
                  setTimeout(() => resolve?.({ type: 'DONE' }), 5000);
                },
                receive: () =>
                  new Promise<{ type: 'DONE' }>((r) => {
                    resolve = r;
                  }),
                dispose: () => {
                  vi.useRealTimers();
                }
              };
            }
          }
        })
      );
      expect(failure).toBeInstanceOf(ModelTestFailureError);
      expect(String(failure.message) + String((failure as any).cause)).toMatch(
        /Timed out/
      );
    }, 20_000);
  });
});
