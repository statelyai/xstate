import { createMachine, types } from '../src/index.ts';
import {
  createDurable,
  selectNextDelivery,
  type NextDelivery
} from '../src/durable/index.ts';
import type {
  AnyEventObject,
  AnyStateMachine,
  TimerKey
} from '../src/index.ts';
import { serializeTimerKey } from '../src/timerKey.ts';

const command = (id: string, acceptedAt: number) => ({ id, acceptedAt });
const timer = (id: string, dueAt: number) => ({ id, dueAt });

describe('selectNextDelivery', () => {
  it('selects a command accepted before a late timer', () => {
    const pay = command('pay', 900);
    const next = selectNextDelivery({
      commands: [pay],
      timers: [timer('expire', 1_000)],
      now: 5_000
    });
    expect(next).toEqual({ type: 'command', command: pay });
    expect(next.type === 'command' && next.command).toBe(pay);
  });

  it('selects an overdue timer before a command accepted after its deadline', () => {
    const expire = timer('expire', 1_000);
    const next = selectNextDelivery({
      commands: [command('pay', 1_001)],
      timers: [expire],
      now: 5_000
    });
    expect(next).toEqual({ type: 'timer', timer: expire });
    expect(next.type === 'timer' && next.timer).toBe(expire);
  });

  it('gives a timer an exact tie with a command', () => {
    const expire = timer('expire', 1_000);
    expect(
      selectNextDelivery({
        commands: [command('pay', 1_000)],
        timers: [expire],
        now: 1_000
      })
    ).toEqual({ type: 'timer', timer: expire });
  });

  it('uses the validated timestamp without reading the record again', () => {
    let reads = 0;
    const pay = {
      get acceptedAt() {
        reads++;
        return 900;
      }
    };
    const expire = {
      get dueAt() {
        reads++;
        return 1_000;
      }
    };
    const next = selectNextDelivery({
      commands: [pay],
      timers: [expire],
      now: 5_000
    });
    expect(reads).toBe(2);
    expect(next.type === 'command' && next.command).toBe(pay);
  });

  it('waits for a future command', () => {
    const pay = command('pay', 1_000);
    const pending = { commands: [pay], timers: [timer('expire', 2_000)] };
    expect(selectNextDelivery({ ...pending, now: 999 })).toEqual({
      type: 'wait',
      wakeAt: 1_000
    });
    expect(selectNextDelivery({ ...pending, now: 1_000 })).toEqual({
      type: 'command',
      command: pay
    });
  });

  it('does not let a future command hold back a due timer', () => {
    const expire = timer('expire', 1_000);
    expect(
      selectNextDelivery({
        commands: [command('pay', 2_000)],
        timers: [expire],
        now: 1_500
      })
    ).toEqual({ type: 'timer', timer: expire });
  });

  it('waits without a deadline when nothing is pending', () => {
    expect(selectNextDelivery({ commands: [], timers: [], now: 0 })).toEqual({
      type: 'wait',
      wakeAt: undefined
    });
  });

  it('selects the earliest entry and keeps input order for equal times', () => {
    const commands = [command('c', 30), command('a', 10), command('b', 10)];
    const timers = [timer('z', 30), timer('x', 20), timer('y', 20)];
    const order: string[] = [];
    let next: NextDelivery<(typeof commands)[number], (typeof timers)[number]>;
    while (
      (next = selectNextDelivery({ commands, timers, now: 30 })).type !== 'wait'
    ) {
      if (next.type === 'command') {
        order.push(next.command.id);
        commands.splice(commands.indexOf(next.command), 1);
      } else {
        order.push(next.timer.id);
        timers.splice(timers.indexOf(next.timer), 1);
      }
    }
    expect(order).toEqual(['a', 'b', 'x', 'y', 'z', 'c']);
  });

  it.each([NaN, Infinity, -Infinity])('rejects %s as a time', (time) => {
    expect(() =>
      selectNextDelivery({ commands: [], timers: [], now: time })
    ).toThrow(`expects a finite \`now\`, received ${time}`);
    expect(() =>
      selectNextDelivery({
        commands: [command('pay', time)],
        timers: [],
        now: 0
      })
    ).toThrow(`expects a finite \`acceptedAt\`, received ${time}`);
    expect(() =>
      selectNextDelivery({
        commands: [],
        timers: [timer('expire', time)],
        now: 0
      })
    ).toThrow(`expects a finite \`dueAt\`, received ${time}`);
  });

  it('matches sorting every entry by time, timers first', () => {
    // Small deterministic generator, so a failure is reproducible.
    let seed = 5980;
    const random = (max: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % max;
    };

    for (let run = 0; run < 2_000; run++) {
      const timers = Array.from({ length: random(4) }, (_, i) =>
        timer(`t${i}`, random(7) - 3)
      );
      const commands = Array.from({ length: random(4) }, (_, i) =>
        command(`c${i}`, random(7) - 3)
      );
      const now = random(9) - 4;
      const [first] = [
        ...timers.map((t) => ({
          at: t.dueAt,
          next: { type: 'timer', timer: t }
        })),
        ...commands.map((c) => ({
          at: c.acceptedAt,
          next: { type: 'command', command: c }
        }))
      ].sort((a, b) => a.at - b.at);

      expect(selectNextDelivery({ commands, timers, now })).toEqual(
        first && first.at <= now
          ? first.next
          : { type: 'wait', wakeAt: first?.at }
      );
    }
  });

  describe('in a durable host', () => {
    /** Selects at each wakeup until nothing is ready, as a host would. */
    async function run(
      machine: AnyStateMachine,
      commands: { acceptedAt: number; event: AnyEventObject }[],
      wakeups: number[]
    ) {
      let logicalNow = 0;
      const deliveries: string[] = [];
      const waits: (number | undefined)[] = [];
      const timers = new Map<
        string,
        { key: string; dueAt: number; event: AnyEventObject }
      >();
      const keyOf = (address: string, timerKey: TimerKey) =>
        `${address}:${JSON.stringify(timerKey)}`;
      const durable = createDurable(machine, {
        now: () => logicalNow,
        scheduleTimer: (source, timerKey, delay) => {
          const key = keyOf(source.address, timerKey);
          timers.set(key, {
            key,
            dueAt: logicalNow + delay,
            event: { type: 'xstate.timer', ...timerKey }
          });
        },
        cancelTimer: (source, timerKey) => {
          // A cancellation may omit the occurrence, so match the logical key.
          for (const [key, { event }] of timers) {
            const { type: _, ...pending } = event;
            if (
              key.startsWith(`${source.address}:`) &&
              serializeTimerKey(pending as unknown as TimerKey) ===
                serializeTimerKey(timerKey)
            ) {
              timers.delete(key);
            }
          }
        },
        executeAction: (action, _metadata, runtime) => action.exec(runtime),
        waitForEvent: () => Promise.reject(new Error('not used'))
      });

      let [state, effects] = durable.initialTransition();
      await durable.executeEffects(effects);
      for (const now of wakeups) {
        const select = () =>
          selectNextDelivery({ commands, timers: timers.values(), now });
        let next = select();
        while (next.type !== 'wait') {
          let event: AnyEventObject;
          if (next.type === 'command') {
            const { command: delivered } = next;
            logicalNow = delivered.acceptedAt;
            event = delivered.event;
            commands = commands.filter((entry) => entry !== delivered);
          } else {
            logicalNow = next.timer.dueAt;
            event = next.timer.event;
            timers.delete(next.timer.key);
          }
          deliveries.push(`${next.type}@${logicalNow}`);
          [state, effects] = durable.transition(state, event as any);
          await durable.executeEffects(effects);
          next = select();
        }
        waits.push(next.wakeAt);
      }
      return { value: state.value, deliveries, waits };
    }

    it('ignores a stale wakeup for a replaced timer', async () => {
      const machine = createMachine({
        schemas: {
          events: { REPLACE: types<{}>() },
          internalEvents: { EXPIRE: types<{}>() }
        },
        initial: 'waiting',
        states: {
          waiting: {
            entry: (_, enq) =>
              enq.raise({ type: 'EXPIRE' }, { id: 'shared', delay: 100 }),
            on: {
              REPLACE: (_, enq) => {
                enq.cancel('shared');
                enq.raise({ type: 'EXPIRE' }, { id: 'shared', delay: 100 });
              },
              EXPIRE: { target: 'done' }
            }
          },
          done: { type: 'final' }
        }
      });

      // The wakeup at 100 was registered for the timer replaced at 60.
      expect(
        await run(
          machine,
          [{ acceptedAt: 60, event: { type: 'REPLACE' } }],
          [60, 100, 160]
        )
      ).toEqual({
        value: 'done',
        deliveries: ['command@60', 'timer@160'],
        waits: [160, 160, undefined]
      });
    });

    it('delivers in the same order when one late wakeup covers chained timers', async () => {
      const machine = createMachine({
        schemas: { events: { GO: types<{}>() } },
        initial: 'a',
        states: {
          a: { after: { 1_000: { target: 'b' } } },
          b: {
            after: { 1_000: { target: 'c' } },
            on: { GO: { target: 'overtook' } }
          },
          c: { on: { GO: { target: 'done' } } },
          overtook: {},
          done: {}
        }
      });
      const go = () => [{ acceptedAt: 2_500, event: { type: 'GO' } }];

      const onTime = await run(machine, go(), [1_000, 2_000, 2_500]);
      const late = await run(machine, go(), [5_000]);

      expect(onTime.value).toBe('done');
      expect(onTime.deliveries).toEqual([
        'timer@1000',
        'timer@2000',
        'command@2500'
      ]);
      expect(late.value).toBe(onTime.value);
      expect(late.deliveries).toEqual(onTime.deliveries);
    });
  });
});
