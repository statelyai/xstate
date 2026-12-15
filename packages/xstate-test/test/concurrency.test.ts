import * as fc from 'fast-check';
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
    await propertyTest(stampMachine, {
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
  });
});
