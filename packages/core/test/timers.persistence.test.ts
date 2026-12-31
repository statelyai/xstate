import { expect, vi } from 'vitest';
import {
  createActor,
  deliverEvent,
  createAsyncLogic,
  createMachine,
  SimulatedClock
} from '../src';
import { restoreActor } from '../src/persist/index.ts';

const createLightMachine = () =>
  createMachine({
    initial: 'green',
    states: {
      green: {
        after: { 1000: { target: 'yellow' } },
        on: { STOP: { target: 'red' } }
      },
      yellow: {},
      red: {}
    }
  });

function getTimers(persisted: unknown): any[] {
  return (persisted as any).timers;
}

describe('persisted logical timers', () => {
  it('persists timer intent without runtime clock bookkeeping', () => {
    const actor = createActor(createLightMachine(), {
      clock: new SimulatedClock()
    }).start();

    const persisted = actor.getPersistedSnapshot();
    const [timer] = getTimers(persisted);

    expect(timer).toEqual({
      occurrence: 0,
      delay: 1000,
      type: '@xstate.raise',
      event: {
        type: 'xstate.after',
        delay: 1000,
        stateId: 'green'
      },
      target: 'self'
    });
    expect(timer).not.toHaveProperty('scheduledAt');
    expect(timer).not.toHaveProperty('scheduledAt');
    expect(timer).not.toHaveProperty('dueAt');
    expect(timer).not.toHaveProperty('elapsed');
    expect(() => JSON.stringify(persisted)).not.toThrow();
  });

  it('does not persist timers that were cancelled', () => {
    const actor = createActor(createLightMachine(), {
      clock: new SimulatedClock()
    }).start();
    actor.send({ type: 'STOP' });

    expect(getTimers(actor.getPersistedSnapshot())).toEqual([]);
  });

  it('restarts logical timers with their declared delay when locally restored', () => {
    const actor = createActor(createLightMachine(), {
      clock: new SimulatedClock()
    }).start();
    const persisted = actor.getPersistedSnapshot();
    actor.stop();

    const clock = new SimulatedClock();
    const restored = restoreActor(createLightMachine(), persisted, {
      clock
    }).start();

    clock.increment(999);
    expect(restored.getSnapshot().value).toBe('green');
    clock.increment(1);
    expect(restored.getSnapshot().value).toBe('yellow');
  });

  it('materializes a restored invoke timeout for the current child session', () => {
    const child = createAsyncLogic({ run: () => new Promise(() => {}) });
    const machine = createMachine({
      actors: { child },
      initial: 'working',
      states: {
        working: {
          invoke: {
            id: 'child',
            src: 'child',
            timeout: 100,
            onTimeout: { target: 'timedOut' }
          }
        },
        timedOut: {}
      }
    });
    const original = createActor(machine, {
      clock: new SimulatedClock()
    }).start();
    const originalSessionId = original.getSnapshot().children.child!.sessionId;
    const persisted = original.getPersistedSnapshot();
    const [persistedTimer] = getTimers(persisted);
    original.stop();

    expect(persistedTimer.event).toEqual({
      type: 'xstate.timeout.actor',
      actorId: 'child'
    });

    const clock = new SimulatedClock();
    const restored = restoreActor(machine, persisted, { clock }).start();
    expect(restored.getSnapshot().children.child!.sessionId).not.toBe(
      originalSessionId
    );

    clock.increment(100);
    expect(restored.getSnapshot().value).toBe('timedOut');
  });

  it('cancels a restored timer when its declaring state exits', () => {
    const actor = createActor(createLightMachine(), {
      clock: new SimulatedClock()
    }).start();
    const persisted = actor.getPersistedSnapshot();
    actor.stop();

    const clock = new SimulatedClock();
    const restored = restoreActor(createLightMachine(), persisted, {
      clock
    }).start();

    restored.send({ type: 'STOP' });
    clock.increment(2000);
    expect(restored.getSnapshot().value).toBe('red');
  });

  it('round-trips timers through a restored-but-never-started actor', () => {
    const actor = createActor(createLightMachine(), {
      clock: new SimulatedClock()
    }).start();
    const persisted = actor.getPersistedSnapshot();
    actor.stop();

    const idle = restoreActor(createLightMachine(), persisted);
    const rePersisted = idle.getPersistedSnapshot();
    const [timer] = getTimers(rePersisted);

    expect(timer).toMatchObject({ delay: 1000, target: 'self' });
  });

  it('restores timers of rehydrated child actors', () => {
    const child = createMachine({
      initial: 'waiting',
      states: {
        waiting: { after: { 1000: { target: 'done' } } },
        done: { type: 'final' }
      }
    });
    const parent = createMachine({
      actors: { child },
      initial: 'working',
      states: {
        working: {
          invoke: {
            src: 'child',
            onDone: { target: 'finished' }
          }
        },
        finished: {}
      }
    });

    const actor = createActor(parent, {
      clock: new SimulatedClock()
    }).start();
    const persisted = actor.getPersistedSnapshot();
    actor.stop();

    const [childEntry] = Object.values((persisted as any).children) as any[];
    expect(getTimers(childEntry.snapshot)).toHaveLength(1);

    const clock = new SimulatedClock();
    const restored = restoreActor(parent, persisted, { clock }).start();

    expect(restored.getSnapshot().value).toBe('working');
    clock.increment(1000);
    expect(restored.getSnapshot().value).toBe('finished');
  });

  it('restores the logical target of a delayed child send', () => {
    const received = vi.fn();
    const child = createMachine({
      on: { PING: ({ event }, enq) => enq(received, event) }
    });
    const parent = createMachine({
      actors: { child },
      invoke: { id: 'child', src: 'child' },
      on: {
        SCHEDULE: ({ children }, enq) => {
          enq.sendTo(
            children.child,
            { type: 'PING' },
            {
              id: 'ping',
              delay: 100
            }
          );
        }
      }
    });
    const actor = createActor(parent, {
      clock: new SimulatedClock()
    }).start();
    actor.send({ type: 'SCHEDULE' });
    const persisted = actor.getPersistedSnapshot();
    actor.stop();

    expect(getTimers(persisted).find((t) => t.id === 'ping')).toMatchObject({
      type: '@xstate.sendTo',
      target: 'child',
      event: { type: 'PING' }
    });

    const clock = new SimulatedClock();
    restoreActor(parent, persisted, { clock }).start();
    clock.increment(100);

    expect(received).toHaveBeenCalledWith({ type: 'PING' });
  });

  it('restores the logical parent target of a delayed child send', () => {
    const received = vi.fn();
    const child = createMachine({
      on: {
        SCHEDULE: ({ parent }, enq) =>
          enq.sendTo(
            parent,
            { type: 'PING' },
            { id: 'ping-parent', delay: 100 }
          )
      }
    });
    const parent = createMachine({
      actors: { child },
      invoke: { id: 'child', src: 'child' },
      on: {
        START: ({ children }, enq) =>
          enq.sendTo(children.child, { type: 'SCHEDULE' }),
        PING: ({ event }, enq) => enq(received, event)
      }
    });
    const actor = createActor(parent).start();
    actor.send({ type: 'START' });
    const persisted = actor.getPersistedSnapshot();
    actor.stop();

    const [childEntry] = Object.values((persisted as any).children) as any[];
    expect(
      childEntry.snapshot.timers.find((t: any) => t.id === 'ping-parent').target
    ).toEqual({
      type: 'parent'
    });

    const clock = new SimulatedClock();
    restoreActor(parent, persisted, { clock }).start();
    clock.increment(100);

    expect(received).toHaveBeenCalledWith({ type: 'PING' });
  });

  it('does not rebind a delayed send to a replacement child with the same id', () => {
    const child = createMachine({});
    const parent = createMachine({
      actors: { child },
      initial: 'active',
      states: {
        active: {
          invoke: { id: 'child', src: 'child' },
          on: {
            SCHEDULE: ({ children }, enq) =>
              enq.sendTo(
                children.child,
                { type: 'PING' },
                { id: 'ping', delay: 100 }
              ),
            REENTER: { target: 'active', reenter: true }
          }
        }
      }
    });
    const actor = createActor(parent).start();
    actor.send({ type: 'SCHEDULE' });
    actor.send({ type: 'REENTER' });

    expect(() => actor.getPersistedSnapshot()).toThrow(
      "Unable to persist timer 'ping'"
    );
  });

  it('keeps snapshot order for equal delays restarted on a simulated clock', () => {
    vi.useFakeTimers();
    try {
      const machine = createMachine({
        context: { order: '' },
        entry: (_, enq) => {
          enq.raise({ type: 'A' }, { id: 'first', delay: 100 });
          enq.raise({ type: 'B' }, { delay: 100 });
        },
        on: {
          REPLACE: (_, enq) =>
            enq.raise({ type: 'A' }, { id: 'first', delay: 100 }),
          A: ({ context }) => ({ context: { order: context.order + 'A' } }),
          B: ({ context }) => ({ context: { order: context.order + 'B' } })
        }
      });
      const original = createActor(machine).start();
      vi.advanceTimersByTime(10);
      original.send({ type: 'REPLACE' });
      const persisted = original.getPersistedSnapshot();
      original.stop();
      vi.advanceTimersByTime(200);

      const clock = new SimulatedClock();
      const restored = restoreActor(machine, persisted, { clock }).start();
      clock.increment(99);
      expect(restored.getSnapshot().context.order).toBe('');
      clock.increment(1);
      expect(restored.getSnapshot().context.order).toBe('AB');
      restored.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps future timers in their original slots among overdue timers', () => {
    vi.useFakeTimers();
    try {
      const machine = createMachine({
        entry: (_, enq) => {
          for (const delay of [500, 200, 400, 100]) {
            enq.raise({ type: 'TICK' }, { delay });
          }
        },
        on: { TICK: {} }
      });
      const actor = createActor(machine).start();
      const persisted = actor.getPersistedSnapshot();
      actor.stop();
      vi.advanceTimersByTime(300);

      const clock = { setTimeout: vi.fn(setTimeout), clearTimeout };
      const restored = restoreActor(machine, persisted, { clock }).start();
      expect(clock.setTimeout.mock.calls.map(([, delay]) => delay)).toEqual([
        200, 0, 100, 0
      ]);
      restored.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('delivers overdue timers in deadline order when restored', () => {
    vi.useFakeTimers();
    const machine = createMachine({
      initial: 'open',
      on: {
        REMIND: { target: '.reminded' },
        EXPIRE: { target: '.expired' }
      },
      states: {
        open: {
          entry: (_, enq) => {
            enq.raise({ type: 'EXPIRE' }, { delay: 200 });
            enq.raise({ type: 'REMIND' }, { delay: 100 });
          }
        },
        reminded: {},
        expired: {}
      }
    });
    const actor = createActor(machine).start();
    const persisted = actor.getPersistedSnapshot();
    actor.stop();
    vi.advanceTimersByTime(300);

    const states: unknown[] = [];
    const restored = restoreActor(machine, persisted);
    restored.subscribe((snapshot) => states.push(snapshot.value));
    restored.start();
    vi.advanceTimersByTime(1);
    vi.useRealTimers();

    expect(states).toEqual(['open', 'reminded', 'expired']);
  });
});

it.each([undefined, 0, 20])(
  'keeps restored timer occurrences ahead of a counter of %s',
  (nextTimerOccurrence) => {
    const clock = new SimulatedClock();
    const machine = createMachine({
      context: { expired: 0 },
      entry: (_, enq) =>
        enq.raise({ type: 'EXPIRE' }, { id: 'shared', delay: 100 }),
      on: {
        REPLACE: (_, enq) =>
          enq.raise({ type: 'EXPIRE' }, { id: 'shared', delay: 100 }),
        EXPIRE: ({ context }) => ({ context: { expired: context.expired + 1 } })
      }
    });
    const original = createActor(machine, { clock }).start();
    const persisted = {
      ...original.getPersistedSnapshot(),
      nextTimerOccurrence
    };
    const occurrence = getTimers(persisted)[0].occurrence;
    original.stop();
    const restored = restoreActor(machine, persisted, { clock }).start();
    restored.send({ type: 'REPLACE' });
    expect(restored.getSnapshot().timers[0].occurrence).toBe(
      nextTimerOccurrence || 1
    );
    deliverEvent(restored, restored, {
      type: 'xstate.timer',
      id: 'shared',
      occurrence
    });
    expect(restored.getSnapshot().context.expired).toBe(0);
    clock.increment(100);
    expect(restored.getSnapshot().context.expired).toBe(1);
    restored.stop();
  }
);
