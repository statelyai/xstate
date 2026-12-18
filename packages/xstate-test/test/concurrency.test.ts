import * as fc from 'fast-check';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMachine, types } from 'xstate';
import {
  ModelTestFailureError,
  propertyTest,
  replayTest
} from '../src/index.ts';

// One seat. HOLD takes it if it's free; RELEASE frees it if you hold it.
const seatMachine = createMachine({
  schemas: {
    events: {
      HOLD: types<{ user: string }>(),
      RELEASE: types<{ user: string }>()
    }
  },
  context: { holder: null as string | null },
  on: {
    HOLD: ({ context, event }) =>
      context.holder === null ? { context: { holder: event.user } } : undefined,
    RELEASE: ({ context, event }) =>
      context.holder === event.user ? { context: { holder: null } } : undefined
  }
});

type Ev = { type: 'HOLD'; user: string } | { type: 'RELEASE'; user: string };
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function seatSut(options: { locked: boolean; acceptAll?: boolean }) {
  return {
    create: () => {
      let holder: string | null = null;
      let lock = Promise.resolve();
      const hold = async (user: string) => {
        if (holder !== null) return { ok: false };
        await tick(); // read, then write
        holder = user;
        return { ok: true };
      };
      return {
        send: async (event: Ev) => {
          if (event.type === 'RELEASE') {
            if (holder !== event.user) return { ok: !!options.acceptAll };
            holder = null;
            return { ok: true };
          }
          if (!options.locked) return hold(event.user);
          const run = lock.then(() => hold(event.user));
          lock = run.then(() => undefined);
          return run;
        },
        read: () => holder
      };
    },
    projectModel: (snapshot: { context: { holder: string | null } }) =>
      snapshot.context.holder,
    accepted: (reply: unknown) => (reply as { ok: boolean }).ok
  };
}

const events = {
  HOLD: fc.record({ user: fc.constantFrom('ann', 'bob') }),
  RELEASE: fc.record({ user: fc.constantFrom('ann', 'bob') })
};

async function failureOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ModelTestFailureError) return error;
    throw error;
  }
  throw new Error('expected the campaign to fail');
}

describe('sut.accepted', () => {
  it('fails when the SUT accepts an event the model has no transition for', async () => {
    const failure = await failureOf(
      propertyTest(seatMachine, {
        seed: 1,
        numRuns: 50,
        events,
        sut: seatSut({ locked: true, acceptAll: true })
      })
    );
    expect(failure.message).toMatch(
      /SUT accepted RELEASE, but the model has no transition for it/
    );
  });

  it('passes when replies agree with the model', async () => {
    await propertyTest(seatMachine, {
      seed: 1,
      numRuns: 50,
      events,
      sut: seatSut({ locked: true })
    });
  });
});

describe('concurrency', () => {
  it('finds a check-then-write race that sequential runs miss', async () => {
    const sut = seatSut({ locked: false });
    // One event at a time, the race never shows.
    await propertyTest(seatMachine, { seed: 1, numRuns: 100, events, sut });

    const failure = await failureOf(
      propertyTest(seatMachine, {
        seed: 1,
        numRuns: 100,
        concurrency: 2,
        events,
        sut
      })
    );
    expect(failure.message).toMatch(/Round \[HOLD \| HOLD\] matches no order/);
    expect(failure.message).toMatch(/\[round \d+\]/);
    await expect(
      replayTest(seatMachine, failure.fixture!, { sut })
    ).rejects.toThrow(/matches no order/);
  });

  it('passes when the SUT serializes overlapping calls', async () => {
    const result = await propertyTest(seatMachine, {
      seed: 1,
      numRuns: 100,
      concurrency: 2,
      events,
      sut: seatSut({ locked: true })
    });
    expect(result.coverage.steps).toBeGreaterThan(0);
  });

  it('only supports pure mode, and 1 to 4 events per round', async () => {
    await expect(
      propertyTest(seatMachine, {
        seed: 1,
        concurrency: 2,
        mode: 'executed',
        events
      })
    ).rejects.toThrow(/concurrency rounds need mode: 'pure'/);
    await expect(
      propertyTest(seatMachine, { seed: 1, concurrency: 9, events })
    ).rejects.toThrow(/concurrency must be an integer from 1 to 4/);
  });

  it('keeps every order that fits a round until later steps tell them apart', async () => {
    // STAMP records the time; a stamp 2 or more ticks old is stale. After a
    // round [STAMP | TICK] the observation can't tell which ran first, so both
    // orders stay possible until a later TICK shows whether the stamp is stale.
    const stampMachine = createMachine({
      schemas: { events: { STAMP: types<{}>(), TICK: types<{}>() } },
      context: { now: 0, stamp: 0 },
      on: {
        STAMP: ({ context }) => ({
          context: { ...context, stamp: context.now }
        }),
        TICK: ({ context }) => ({
          context: { ...context, now: context.now + 1 }
        })
      }
    });
    const view = (now: number, stamp: number) => ({
      now,
      stale: now - stamp >= 2
    });
    const result = await propertyTest(stampMachine, {
      seed: 1,
      numRuns: 200,
      concurrency: 2,
      events: { STAMP: fc.constant({}), TICK: fc.constant({}) },
      sut: {
        create: () => {
          let now = 0;
          let stamp = 0;
          return {
            send: async (event: { type: string }) => {
              if (event.type === 'TICK') {
                now++;
                return;
              }
              await tick(); // the stamp is written after a round trip
              stamp = now;
            },
            read: () => view(now, stamp)
          };
        },
        projectModel: (snapshot: { context: { now: number; stamp: number } }) =>
          view(snapshot.context.now, snapshot.context.stamp)
      }
    });
    // Switching to another order does not count the switched step twice.
    const { 'xstate.init': _init, ...counts } =
      result.coverage.eventTypes.counts;
    const eventCount = Object.values(counts).reduce(
      (sum, count) => sum + count,
      0
    );
    expect(eventCount).toBe(result.coverage.steps);
  });
});

// A counter whose increments arrive concurrently; ADD only when below 3.
const counterMachine = createMachine({
  schemas: { events: { INC: types<{}>() } },
  context: { count: 0 },
  on: {
    INC: ({ context }) =>
      context.count < 3 ? { context: { count: context.count + 1 } } : undefined
  }
});

function counterSut(
  log: { contexts: unknown[]; sends: string[] } = { contexts: [], sends: [] }
) {
  return {
    create: () => {
      let count = 0;
      return {
        send: async (event: { type: 'INC' }, context: unknown) => {
          log.contexts.push(context);
          log.sends.push(event.type);
          await tick();
          if (count >= 3) return { ok: false };
          count++;
          return { ok: true };
        },
        read: () => count
      };
    },
    projectModel: (snapshot: { context: { count: number } }) =>
      snapshot.context.count,
    accepted: (reply: unknown) => (reply as { ok: boolean }).ok
  };
}

describe('concurrency rounds (review fixes)', () => {
  it('checks once per round, at the settled round boundary', async () => {
    let assertions = 0;
    const sut = counterSut();
    const result = await propertyTest(counterMachine, {
      seed: 3,
      numRuns: 30,
      concurrency: 2,
      events: { INC: fc.constant({}) },
      sut: {
        ...sut,
        create: () => {
          const session = sut.create();
          return {
            ...session,
            // Reads the SUT: at an intermediate state of a round it would
            // see the count after the whole round.
            states: {
              '*': async (snapshot: { context: { count: number } }) => {
                assertions++;
                expect(await session.read()).toBe(snapshot.context.count);
              }
            }
          };
        }
      }
    });
    expect(assertions).toBeGreaterThan(0);
    expect(result.coverage.steps).toBeGreaterThan(0);
  });

  it('sends round events with the round and the snapshot each would give alone', async () => {
    const log = { contexts: [] as any[], sends: [] as string[] };
    await propertyTest(counterMachine, {
      seed: 3,
      numRuns: 10,
      concurrency: 2,
      events: { INC: fc.constant({}) },
      sut: counterSut(log)
    });
    const inRound = log.contexts.filter((context) => context.round);
    expect(inRound.length).toBeGreaterThan(0);
    for (const context of inRound) {
      expect(context.round.size).toBeGreaterThanOrEqual(2);
      expect(context.snapshot.context.count).toBeGreaterThanOrEqual(1);
    }
  });

  it('records every send of a failing round, with its send position', async () => {
    const failure = await failureOf(
      propertyTest(counterMachine, {
        seed: 3,
        numRuns: 30,
        concurrency: 2,
        events: { INC: fc.constant({}) },
        sut: {
          ...counterSut(),
          create: () => {
            const session = counterSut().create();
            return {
              ...session,
              check: async () => {
                if ((await session.read()) >= 2) throw new Error('two');
              }
            };
          }
        }
      })
    );
    const commands = failure.fixture!.timeline.map(
      (entry) => entry.command as { round?: number; sent?: number }
    );
    const last = commands.at(-1)!;
    expect(last.round).toBeDefined();
    const round = commands.filter((command) => command.round === last.round);
    expect(round.length).toBeGreaterThanOrEqual(2);
    expect(round.map((command) => command.sent).sort()).toEqual(
      round.map((_, index) => index)
    );
  });

  it('rejects a replayed round with more than 4 events before sending', async () => {
    const log = { contexts: [] as unknown[], sends: [] as string[] };
    const event = (sent: number) => ({
      command: {
        type: 'event',
        event: { type: 'INC' },
        phase: 'generated',
        origin: 'generator',
        round: 0,
        sent
      }
    });
    await expect(
      replayTest(
        counterMachine,
        {
          formatVersion: 2,
          start: { type: 'input', input: undefined },
          timeline: [0, 1, 2, 3, 4].map(event)
        } as never,
        { sut: counterSut(log) }
      )
    ).rejects.toThrow(/at most 4 events/);
    expect(log.sends).toEqual([]);
  });

  it("never puts 'unsendable' events in a round where another event can disable them", async () => {
    const holdsWhileTaken: string[] = [];
    const sut = seatSut({ locked: true });
    await propertyTest(seatMachine, {
      seed: 2,
      numRuns: 100,
      concurrency: 2,
      events: {
        HOLD: {
          generate: fc.record({ user: fc.constantFrom('ann', 'bob') }),
          offModel: 'unsendable'
        },
        RELEASE: events.RELEASE
      },
      sut: {
        ...sut,
        create: () => {
          const session = sut.create();
          let pendingHolds = 0;
          return {
            ...session,
            send: async (event: Ev) => {
              if (event.type === 'HOLD') {
                if (pendingHolds > 0 || session.read() !== null) {
                  holdsWhileTaken.push(event.user);
                }
                pendingHolds++;
                try {
                  return await session.send(event);
                } finally {
                  pendingHolds--;
                }
              }
              return session.send(event);
            }
          };
        }
      }
    });
    expect(holdsWhileTaken).toEqual([]);
  });

  it('honors offModelRatio: 0 inside rounds', async () => {
    const result = await propertyTest(seatMachine, {
      seed: 4,
      numRuns: 50,
      concurrency: 2,
      offModelRatio: 0,
      events: { RELEASE: events.RELEASE, HOLD: events.HOLD },
      sut: seatSut({ locked: true })
    });
    // With the seat free at the start of every round, RELEASE is always
    // off-model there; the ratio keeps those picks out of rounds.
    expect(result.coverage.offModelSteps).toBeLessThan(
      result.coverage.steps / 4
    );
  });

  it("replays a round with a recorded 'rejected' off-model policy", async () => {
    const sut = {
      create: () => {
        let holder: string | null = null;
        return {
          send: async (event: Ev) => {
            await tick();
            if (event.type === 'RELEASE') {
              if (holder !== event.user) throw new Error('409');
              holder = null;
            } else if (holder === null) {
              holder = event.user;
            }
          },
          read: () => holder
        };
      },
      projectModel: (snapshot: { context: { holder: string | null } }) =>
        snapshot.context.holder
    };
    const caseEvents = {
      HOLD: events.HOLD,
      RELEASE: { generate: events.RELEASE, offModel: 'rejected' as const }
    };
    const result = await propertyTest(seatMachine, {
      seed: 5,
      numRuns: 30,
      concurrency: 2,
      events: caseEvents,
      sut
    });
    expect(result.coverage.offModelSteps).toBeGreaterThan(0);
    // A recorded round with a rejected RELEASE replays without the
    // `events` config.
    await replayTest(
      seatMachine,
      {
        formatVersion: 2,
        start: { type: 'input', input: undefined },
        timeline: [
          {
            command: {
              type: 'event',
              event: { type: 'HOLD', user: 'ann' },
              phase: 'generated',
              origin: 'generator',
              round: 0,
              sent: 0
            }
          },
          {
            command: {
              type: 'event',
              event: { type: 'RELEASE', user: 'bob' },
              phase: 'generated',
              origin: 'generator',
              offModel: 'rejected',
              round: 0,
              sent: 1
            }
          }
        ]
      } as never,
      { sut, expect: 'pass' }
    );
  });
});

describe("'unsendable' after an ambiguous round", () => {
  it('is not sent while any state the model could be in disables it', async () => {
    // A adds 1 and B doubles; the observation hides n, so a round [A | B]
    // leaves both orders possible. HOLD is only handled while n is even.
    const machine = createMachine({
      schemas: {
        events: { A: types<{}>(), B: types<{}>(), HOLD: types<{}>() }
      },
      context: { n: 1 },
      on: {
        A: ({ context }) => ({ context: { n: context.n + 1 } }),
        B: ({ context }) => ({ context: { n: context.n * 2 } }),
        HOLD: ({ context }) =>
          context.n % 2 === 0 ? { context: { n: context.n } } : undefined
      }
    });
    const sentWhileOdd: number[] = [];
    await propertyTest(machine, {
      seed: 7,
      numRuns: 100,
      concurrency: 2,
      events: {
        A: fc.constant({}),
        B: fc.constant({}),
        HOLD: { generate: fc.constant({}), offModel: 'unsendable' }
      },
      sut: {
        create: () => {
          let n = 1;
          return {
            send: async (event: { type: string }) => {
              if (event.type === 'HOLD') {
                if (n % 2 !== 0) sentWhileOdd.push(n);
                return;
              }
              // The later call lands first: A waits longer than B.
              await tick();
              if (event.type === 'A') await tick();
              n = event.type === 'A' ? n + 1 : n * 2;
            },
            read: () => 'hidden'
          };
        },
        projectModel: () => 'hidden'
      }
    });
    expect(sentWhileOdd).toEqual([]);
  });
});

it('counts the step in coverage when an invariant fails after an ambiguous round', async () => {
  // Same STAMP/TICK model as above: an invariant that fails late must still
  // see every executed step in the failure's coverage.
  const stampMachine = createMachine({
    schemas: { events: { STAMP: types<{}>(), TICK: types<{}>() } },
    context: { now: 0, stamp: 0 },
    on: {
      STAMP: ({ context }) => ({ context: { ...context, stamp: context.now } }),
      TICK: ({ context }) => ({
        context: { ...context, now: context.now + 1 }
      })
    }
  });
  const failure = await failureOf(
    propertyTest(stampMachine, {
      seed: 1,
      numRuns: 200,
      concurrency: 2,
      events: { STAMP: fc.constant({}), TICK: fc.constant({}) },
      invariant: ({ snapshot }) => {
        if (snapshot.context.now >= 4) throw new Error('late');
      },
      sut: {
        create: () => {
          let now = 0;
          return {
            send: async (event: { type: string }) => {
              if (event.type === 'TICK') now++;
            },
            read: () => now
          };
        },
        projectModel: (snapshot: { context: { now: number } }) =>
          snapshot.context.now
      }
    })
  );
  const coverage = failure.coverage!;
  const { 'xstate.init': _init, ...counts } = coverage.eventTypes.counts;
  expect(Object.values(counts).reduce((sum, count) => sum + count, 0)).toBe(
    coverage.steps
  );
});

describe('roundOrder', () => {
  // A register: SET stores its value, so the last SET of a round wins.
  const registerMachine = createMachine({
    schemas: { events: { SET: types<{ value: number }>() } },
    context: { value: 0 },
    on: { SET: ({ event }) => ({ context: { value: event.value } }) }
  });

  // An in-process register, called in send order. The buggy one keeps the
  // first SET of a tick and drops the rest; some other order explains that.
  function registerSut(options: { keepsFirst: boolean }) {
    return {
      create: () => {
        let value = 0;
        let setThisTick = false;
        return {
          send: (event: { type: 'SET'; value: number }) => {
            if (options.keepsFirst && setThisTick) return;
            value = event.value;
            setThisTick = true;
            queueMicrotask(() => {
              setThisTick = false;
            });
          },
          read: () => value
        };
      },
      projectModel: (snapshot: { context: { value: number } }) =>
        snapshot.context.value
    };
  }

  const setEvents = {
    SET: fc.record({ value: fc.integer({ min: 1, max: 9 }) })
  };

  it("accepts any order by default, so it can't see a dropped later call", async () => {
    await expect(
      propertyTest(registerMachine, {
        seed: 1,
        numRuns: 100,
        concurrency: 2,
        events: setEvents,
        sut: registerSut({ keepsFirst: true })
      })
    ).resolves.toBeDefined();
  });

  it("with 'sent', only the send order explains a round", async () => {
    const failure = await failureOf(
      propertyTest(registerMachine, {
        seed: 1,
        numRuns: 100,
        concurrency: 2,
        roundOrder: 'sent',
        events: setEvents,
        sut: registerSut({ keepsFirst: true })
      })
    );
    expect(failure.message).toMatch(/Round \[SET \| SET\] matches no order/);
    expect(failure.fixture!.roundOrder).toBe('sent');
    await expect(
      replayTest(registerMachine, failure.fixture!, {
        sut: registerSut({ keepsFirst: true })
      })
    ).rejects.toThrow(/Round \[SET \| SET\] matches no order/);
  });

  it("passes with 'sent' when the SUT handles calls in send order", async () => {
    const result = await propertyTest(registerMachine, {
      seed: 1,
      numRuns: 100,
      concurrency: 2,
      roundOrder: 'sent',
      events: setEvents,
      sut: registerSut({ keepsFirst: false })
    });
    expect(result.coverage.sutComparisons).toBeGreaterThan(0);
  });

  it("keeps 'sent' failures out of the default store key of 'any' campaigns", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xstate-test-round-order-'));
    try {
      const options = {
        seed: 1,
        numRuns: 100,
        concurrency: 2,
        events: setEvents,
        sut: registerSut({ keepsFirst: true }),
        failures: { dir }
      };
      await failureOf(
        propertyTest(registerMachine, { ...options, roundOrder: 'sent' })
      );
      // The saved 'sent' failure is not replayed under the default order.
      await expect(
        propertyTest(registerMachine, options)
      ).resolves.toBeDefined();
      expect(readdirSync(dir)).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects values other than 'any' and 'sent'", async () => {
    await expect(
      propertyTest(registerMachine, {
        seed: 1,
        concurrency: 2,
        roundOrder: 'reversed' as never,
        events: setEvents
      })
    ).rejects.toThrow(/roundOrder must be 'any' or 'sent'/);
  });
});
