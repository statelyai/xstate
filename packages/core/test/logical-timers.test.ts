import { describe, expect, it, vi } from 'vitest';
import {
  createCallbackLogic,
  createActor,
  createMachine,
  getMicrosteps,
  initialTransition,
  isBuiltInExecutableEffect,
  transition,
  SimulatedClock,
  type ActorSystemRuntime
} from '../src/index.ts';

describe('logical snapshot timers', () => {
  it('declares a pending timer in the pure initial snapshot', async () => {
    const machine = createMachine({
      initial: 'red',
      states: {
        red: { after: { 100: { target: 'green' } } },
        green: {}
      }
    });

    const [snapshot, effects] = initialTransition(machine);
    const schedule = effects.find(
      (effect) =>
        isBuiltInExecutableEffect(effect) && effect.type === '@xstate.raise'
    )!;
    const [timer] = snapshot.timers;

    // Built-in timers have no id; their event identifies them.
    expect(schedule.id).toBeUndefined();
    expect(timer).toEqual({
      occurrence: 0,
      delay: 100,
      type: '@xstate.raise',
      event: { type: 'xstate.after', delay: 100, stateId: 'red' },
      target: 'self'
    });
    expect(schedule.event).toEqual(timer.event);
    expect(timer).not.toHaveProperty('scheduledAt');
    expect(timer).not.toHaveProperty('dueAt');
    expect(timer).not.toHaveProperty('elapsed');

    const scheduleTimer = vi.fn<ActorSystemRuntime['scheduleTimer']>();
    await schedule.exec({ scheduleTimer });

    expect(scheduleTimer).toHaveBeenCalledWith(
      schedule.source,
      { event: timer.event, occurrence: timer.occurrence },
      100
    );
  });

  it('keeps wall-clock bookkeeping in the runtime', () => {
    const machine = createMachine({
      initial: 'waiting',
      states: {
        waiting: { after: { 100: { target: 'done' } } },
        done: {}
      }
    });
    const actor = createActor(machine, {
      clock: new SimulatedClock()
    }).start();
    const [timer] = Object.values(actor.system.getSnapshot()._scheduledTimers);

    expect(timer).toMatchObject({
      key: {
        event: {
          type: 'xstate.after',
          delay: 100,
          stateId: 'waiting'
        }
      },
      delay: 100,
      scheduledAt: expect.any(Number),
      dueAt: expect.any(Number)
    });
    expect(actor.getSnapshot().timers[0]).not.toHaveProperty('scheduledAt');
    expect(actor.getSnapshot().timers[0]).not.toHaveProperty('dueAt');
  });

  it('consumes a delayed raise in the same macrostep', () => {
    const machine = createMachine({
      initial: 'red',
      states: {
        red: { after: { 100: { target: 'green' } } },
        green: {}
      }
    });
    const [red] = initialTransition(machine);
    const event = {
      type: 'xstate.after',
      delay: 100,
      stateId: 'red'
    };

    const [timerConsumed, effects] = transition(machine, red, {
      type: 'xstate.timer',
      event
    } as any);

    expect(timerConsumed.value).toBe('green');
    expect(timerConsumed.timers).toEqual([]);
    expect(effects).toEqual([
      expect.objectContaining({
        type: '@xstate.cancel',
        event
      })
    ]);
    expect(effects[0]).not.toHaveProperty('id');
  });

  it('removes cancelled timers and ignores stale timer inputs', () => {
    const machine = createMachine({
      initial: 'waiting',
      states: {
        waiting: {
          after: { 100: { target: 'late' } },
          on: { EXIT: { target: 'done' } }
        },
        late: {},
        done: {}
      }
    });
    const [waiting] = initialTransition(machine);
    const [{ event }] = waiting.timers;

    const [done, exitEffects] = transition(machine, waiting, { type: 'EXIT' });
    expect(done.timers).toEqual([]);
    expect(exitEffects.map((effect) => effect.type)).toEqual([
      '@xstate.cancel'
    ]);

    const [unchanged, staleEffects] = transition(machine, done, {
      type: 'xstate.timer',
      event
    } as any);
    expect(unchanged).toBe(done);
    expect(staleEffects).toEqual([]);
  });

  it.each(['outside', 'event-dependent'])(
    'takes an after transition before reevaluating an %s always guard',
    (guard) => {
      let ready = false;
      const machine = createMachine({
        initial: 'waiting',
        states: {
          waiting: {
            always: ({ event }) =>
              (guard === 'outside' ? ready : event.type !== 'xstate.init')
                ? { target: 'early' }
                : undefined,
            after: { 10: { target: 'elapsed' } }
          },
          early: {},
          elapsed: {}
        }
      });
      const clock = new SimulatedClock();
      const actor = createActor(machine, { clock }).start();

      try {
        expect(actor.getSnapshot().value).toBe('waiting');
        ready = true;
        clock.increment(9);
        expect(actor.getSnapshot().value).toBe('waiting');
        clock.increment(1);
        expect(actor.getSnapshot().value).toBe('elapsed');
      } finally {
        actor.stop();
      }
    }
  );

  it.each(['raise', 'sendTo'])(
    'handles a delayed %s before always and settles before raised events',
    (delivery) => {
      let ready = false;
      const machine = createMachine({
        initial: 'waiting',
        states: {
          waiting: {
            entry: ({ self }, enq) => {
              if (delivery === 'raise') {
                enq.raise({ type: 'EXPIRE' }, { delay: 10 });
              } else {
                enq.sendTo(self, { type: 'EXPIRE' }, { delay: 10 });
              }
            },
            always: () => (ready ? { target: 'early' } : undefined),
            on: { EXPIRE: { target: 'elapsed' } }
          },
          early: {},
          elapsed: {
            entry: (_, enq) => {
              enq.raise({ type: 'INTERNAL' });
            },
            always: ({ event }) =>
              event.type === 'EXPIRE' ? { target: 'settled' } : undefined,
            on: { INTERNAL: { target: 'early' } }
          },
          settled: {}
        }
      });
      const clock = new SimulatedClock();
      const actor = createActor(machine, { clock }).start();

      try {
        ready = true;
        clock.increment(10);
        expect(actor.getSnapshot().value).toBe('settled');
      } finally {
        actor.stop();
      }
    }
  );

  it('handles a state timeout before reevaluating always', () => {
    let ready = false;
    const machine = createMachine({
      initial: 'waiting',
      states: {
        waiting: {
          always: () => (ready ? { target: 'early' } : undefined),
          timeout: 10,
          onTimeout: { target: 'elapsed' }
        },
        early: {},
        elapsed: {}
      }
    });
    const clock = new SimulatedClock();
    const actor = createActor(machine, { clock }).start();

    try {
      ready = true;
      clock.increment(10);
      expect(actor.getSnapshot().value).toBe('elapsed');
    } finally {
      actor.stop();
    }
  });

  it('reevaluates always after an unhandled delayed raise', () => {
    const machine = createMachine({
      initial: 'waiting',
      states: {
        waiting: {
          entry: (_, enq) => {
            enq.raise({ type: 'IGNORED' }, { delay: 10 });
          },
          always: ({ event }) =>
            event.type === 'IGNORED' ? { target: 'settled' } : undefined
        },
        settled: {}
      }
    });
    const clock = new SimulatedClock();
    const actor = createActor(machine, { clock }).start();

    try {
      clock.increment(10);
      expect(actor.getSnapshot().value).toBe('settled');
    } finally {
      actor.stop();
    }
  });

  it('does not reevaluate the sender always transitions for a delayed send to a child', () => {
    let ready = false;
    const received = vi.fn();
    const child = createCallbackLogic(({ receive }) => {
      receive(received);
    });
    const machine = createMachine({
      actors: { child },
      invoke: { id: 'child', src: 'child' },
      initial: 'waiting',
      states: {
        waiting: {
          entry: ({ children }, enq) => {
            enq.sendTo(children.child, { type: 'PING' }, { delay: 10 });
          },
          always: () => (ready ? { target: 'early' } : undefined)
        },
        early: {}
      }
    });
    const clock = new SimulatedClock();
    const actor = createActor(machine, { clock }).start();

    try {
      ready = true;
      clock.increment(10);
      expect(actor.getSnapshot().value).toBe('waiting');
      expect(received).toHaveBeenCalledExactlyOnceWith({ type: 'PING' });
    } finally {
      actor.stop();
    }
  });

  it('uses the same timer mechanism for delayed sends to children', () => {
    const childLogic = createCallbackLogic(() => {});
    const machine = createMachine({
      actors: { childLogic },
      invoke: { id: 'child', src: 'childLogic' },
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
    const [active] = initialTransition(machine);

    const [scheduled, scheduleEffects] = transition(machine, active, {
      type: 'SCHEDULE'
    });
    expect(scheduled.timers).toEqual([
      {
        id: 'ping',
        occurrence: 0,
        delay: 100,
        type: '@xstate.sendTo',
        event: { type: 'PING' },
        target: active.children.child
      }
    ]);
    expect(scheduleEffects).toEqual([
      expect.objectContaining({
        type: '@xstate.sendTo',
        id: 'ping',
        delay: 100
      })
    ]);

    const [consumed, deliveryEffects] = transition(machine, scheduled, {
      type: 'xstate.timer',
      id: 'ping'
    } as any);
    expect(consumed.timers).toEqual([]);
    expect(deliveryEffects).toEqual([
      expect.objectContaining({
        type: '@xstate.sendTo',
        id: undefined,
        delay: undefined,
        target: active.children.child,
        event: { type: 'PING' }
      })
    ]);
  });

  it('numbers anonymous delayed effects deterministically', () => {
    const machine = createMachine({
      on: {
        SCHEDULE: (_, enq) => {
          enq.raise({ type: 'FIRST' }, { delay: 10 });
          enq.raise({ type: 'SECOND' }, { delay: 20 });
        }
      }
    });
    const [initial] = initialTransition(machine);

    const [left, leftEffects] = transition(machine, initial, {
      type: 'SCHEDULE'
    });
    const [right, rightEffects] = transition(machine, initial, {
      type: 'SCHEDULE'
    });

    expect(left.timers).toEqual([
      expect.objectContaining({ seq: 0, event: { type: 'FIRST' } }),
      expect.objectContaining({ seq: 1, event: { type: 'SECOND' } })
    ]);
    expect(left.timers.some((timer) => 'id' in timer)).toBe(false);
    expect(right.timers).toEqual(left.timers);
    expect(leftEffects.map((effect) => (effect as any).seq)).toEqual([0, 1]);
    expect(rightEffects.map((effect) => (effect as any).seq)).toEqual([0, 1]);

    const [fired] = transition(machine, left, {
      type: 'xstate.timer',
      seq: 1
    } as any);
    expect(fired.timers).toEqual([left.timers[0]]);
  });

  it('exposes timer consumption as its own microstep', () => {
    let ready = false;
    const machine = createMachine({
      initial: 'waiting',
      states: {
        waiting: {
          always: () => (ready ? { target: 'early' } : undefined),
          after: { 10: { target: 'done' } }
        },
        early: {},
        done: {}
      }
    });
    const [waiting] = initialTransition(machine);
    const [{ event }] = waiting.timers;
    ready = true;

    const microsteps = getMicrosteps(machine, waiting, {
      type: 'xstate.timer',
      event
    } as any);

    expect(microsteps).toHaveLength(2);
    expect(microsteps[0][0].value).toBe('waiting');
    expect(microsteps[0][0].timers).toEqual([]);
    expect(microsteps[0][1]).toEqual([]);
    expect(microsteps[1][0].value).toBe('done');
    expect(microsteps[1][1]).toEqual([
      expect.objectContaining({ type: '@xstate.cancel', event })
    ]);
  });

  it('cancels remaining timers after child stops when reaching final', () => {
    const child = createCallbackLogic(() => {});
    const machine = createMachine({
      actors: { child },
      initial: 'active',
      states: {
        active: {
          invoke: { id: 'child', src: 'child' },
          on: {
            FINISH: (_, enq) => {
              enq.raise({ type: 'LATE' }, { id: 'late', delay: 100 });
              return { target: 'done' };
            }
          }
        },
        done: { type: 'final' }
      }
    });
    const [active] = initialTransition(machine);

    const [done, effects] = transition(machine, active, { type: 'FINISH' });

    expect(done.status).toBe('done');
    expect(done.children).toEqual({});
    expect(done.timers).toEqual([]);
    expect(effects.map(({ type }) => type)).toEqual([
      '@xstate.stop',
      '@xstate.raise',
      '@xstate.cancel',
      '@xstate.terminate'
    ]);
  });

  it('cancels remaining timers after child stops when explicitly stopped', () => {
    const child = createCallbackLogic(() => {});
    const machine = createMachine({
      actors: { child },
      invoke: { id: 'child', src: 'child' },
      on: {
        SCHEDULE: (_, enq) =>
          enq.raise({ type: 'LATE' }, { id: 'late', delay: 100 })
      }
    });
    const [active] = initialTransition(machine);
    const [scheduled] = transition(machine, active, { type: 'SCHEDULE' });

    const [stopped, effects] = transition(machine, scheduled, {
      type: 'xstate.stop'
    } as any);

    expect(stopped.status).toBe('stopped');
    expect(stopped.children).toEqual({});
    expect(stopped.timers).toEqual([]);
    expect(effects.map(({ type }) => type)).toEqual([
      '@xstate.stop',
      '@xstate.cancel'
    ]);
  });
});

it('keeps anonymous timer keys stable when named timers are also scheduled', () => {
  const machine = createMachine({
    entry: (_, enq) => {
      enq.raise({ type: 'FIRST' }, { id: 'named', delay: 100 });
      enq.raise({ type: 'SECOND' }, { delay: 200 });
    }
  });
  const [snapshot] = initialTransition(machine);
  expect(snapshot.timers[1].seq).toBe(0);
  expect(snapshot.timers.map((timer) => timer.occurrence)).toEqual([0, 1]);
});

it('does not record duplicate sent events when a transition supersedes a timer under the same id', () => {
  const clock = new SimulatedClock();
  const machine = createMachine({
    on: {
      GO: (_, enq) => {
        enq.raise({ type: 'FIRST' }, { id: 'shared', delay: 100 });
        enq.raise({ type: 'SECOND' }, { id: 'shared', delay: 5000 });
      }
    }
  });
  const sent: Array<{ type: string; delay?: number; id?: string }> = [];
  const actor = createActor(machine, {
    clock,
    inspect: (ev) => {
      if (ev.type === '@xstate.transition' && ev.eventType === 'GO') {
        for (const item of ev.sent) {
          sent.push({
            type: item.event.type,
            delay: item.delay,
            id: item.id
          });
        }
      }
    }
  }).start();

  actor.send({ type: 'GO' });
  expect(sent).toEqual([{ type: 'SECOND', delay: 5000, id: 'shared' }]);
  actor.stop();
});

it('clears scheduled runtime timers when cancelling by a partial { event } TimerKey', () => {
  const clock = new SimulatedClock();
  const partialKey = {
    event: { type: 'xstate.after', stateId: 'm.waiting' }
  };
  const machine = createMachine({
    id: 'm',
    initial: 'waiting',
    states: {
      waiting: {
        after: { 1000: { target: 'done' }, 2000: { target: 'late' } },
        on: {
          CANCEL: (_, enq) => {
            enq.cancel(partialKey);
          }
        }
      },
      done: {},
      late: {}
    }
  });
  const actor = createActor(machine, { clock }).start();
  expect(actor.getSnapshot().timers).toHaveLength(2);
  expect(Object.keys(actor.system.getSnapshot()._scheduledTimers)).toHaveLength(
    2
  );

  actor.send({ type: 'CANCEL' });
  expect(actor.getSnapshot().timers).toEqual([]);
  expect(actor.system.getSnapshot()._scheduledTimers).toEqual({});

  clock.increment(2000);
  expect(actor.getSnapshot().value).toBe('waiting');
  actor.stop();
});

it('cancels an invocation timeout only when a full { event } key matches its sessionId', () => {
  const clock = new SimulatedClock();
  const worker = createCallbackLogic(() => {});
  const machine = createMachine({
    id: 'm',
    actors: { worker },
    initial: 'working',
    states: {
      working: {
        invoke: {
          id: 'worker',
          src: 'worker',
          timeout: 1000,
          onTimeout: { target: 'timedOut' }
        },
        on: {
          CANCEL_WRONG: (_, enq) => {
            const wrongKey = {
              event: {
                type: 'xstate.timeout.actor',
                actorId: 'worker',
                sessionId: 'wrong:session'
              }
            };
            enq.cancel(wrongKey);
          },
          CANCEL_LIVE: ({ children }, enq) => {
            const liveKey = {
              event: {
                type: 'xstate.timeout.actor',
                actorId: 'worker',
                sessionId: children.worker.sessionId
              }
            };
            enq.cancel(liveKey);
          }
        }
      },
      timedOut: {}
    }
  });

  const actorA = createActor(machine, { clock }).start();
  actorA.send({ type: 'CANCEL_WRONG' });
  expect(actorA.getSnapshot().timers).toHaveLength(1);
  expect(
    Object.keys(actorA.system.getSnapshot()._scheduledTimers)
  ).toHaveLength(1);
  clock.increment(1000);
  expect(actorA.getSnapshot().value).toBe('timedOut');
  actorA.stop();

  const actorB = createActor(machine, { clock }).start();
  actorB.send({ type: 'CANCEL_LIVE' });
  expect(actorB.getSnapshot().timers).toEqual([]);
  expect(actorB.system.getSnapshot()._scheduledTimers).toEqual({});
  clock.increment(1000);
  expect(actorB.getSnapshot().value).toBe('working');
  actorB.stop();
});

it('replaces only the exact timer key when rescheduling an { event } timer', () => {
  const clock = new SimulatedClock();
  const machine = createMachine({ id: 'm' });
  const actor = createActor(machine, { clock }).start();
  const baseKey = { event: { type: 'PING' } };
  const payloadKey = { event: { type: 'PING', payload: 1 } };

  actor.system.scheduleTimer(actor, baseKey, 100);
  actor.system.scheduleTimer(actor, payloadKey, 200);
  expect(Object.keys(actor.system.getSnapshot()._scheduledTimers)).toHaveLength(
    2
  );

  // Rescheduling `baseKey` must not cancel `payloadKey` even though `baseKey` is a prefix pattern.
  actor.system.scheduleTimer(actor, baseKey, 300);
  expect(Object.keys(actor.system.getSnapshot()._scheduledTimers)).toHaveLength(
    2
  );

  actor.stop();
});

it('handles non-JSON event fields without throwing on unmatched cancels and cancels reconstructed nested direct keys', () => {
  const clock = new SimulatedClock();
  const cyclic: Record<string, unknown> = { type: 'CYCLIC' };
  cyclic.self = cyclic;

  const machine = createMachine({
    id: 'm',
    initial: 'waiting',
    states: {
      waiting: {
        entry: (_, enq) => {
          enq.raise({ type: 'PENDING', big: 1n } as any, { delay: 500 });
        },
        after: { 1000: { target: 'done' } },
        on: {
          CANCEL_BIGINT: (_, enq) => {
            const key = { event: { type: 'OTHER', big: 2n } };
            enq.cancel(key);
          },
          CANCEL_AFTER_EXTRA_BIGINT: (_, enq) => {
            const key = {
              event: {
                type: 'xstate.after',
                stateId: 'm.waiting',
                delay: 1000,
                extra: 3n
              }
            };
            enq.cancel(key);
          },
          CANCEL_CYCLIC: (_, enq) => {
            enq.cancel({ event: cyclic as any });
          }
        }
      },
      done: {}
    }
  });

  const actor = createActor(machine, { clock }).start();
  expect(() => actor.send({ type: 'CANCEL_BIGINT' })).not.toThrow();
  expect(() => actor.send({ type: 'CANCEL_AFTER_EXTRA_BIGINT' })).not.toThrow();
  expect(() => actor.send({ type: 'CANCEL_CYCLIC' })).not.toThrow();
  expect(actor.getSnapshot().timers).toHaveLength(2);
  expect(Object.keys(actor.system.getSnapshot()._scheduledTimers)).toHaveLength(
    2
  );

  actor.system.scheduleTimer(
    actor,
    { event: { type: 'DIRECT', meta: { a: 1 } } as any },
    100
  );
  expect(Object.keys(actor.system.getSnapshot()._scheduledTimers)).toHaveLength(
    3
  );
  actor.system.cancelTimer(actor, {
    event: { type: 'DIRECT', meta: { a: 1 } } as any
  });
  expect(Object.keys(actor.system.getSnapshot()._scheduledTimers)).toHaveLength(
    2
  );

  actor.stop();
});

it('preserves original invocation timeout sessionId for direct core scheduler cancellation', () => {
  const clock = new SimulatedClock();
  const worker = createCallbackLogic(() => {});
  const machine = createMachine({
    id: 'm',
    actors: { worker },
    initial: 'working',
    states: {
      working: {
        invoke: {
          id: 'worker',
          src: 'worker',
          timeout: 1000,
          onTimeout: { target: 'timedOut' }
        }
      },
      timedOut: {}
    }
  });

  const actorA = createActor(machine, { clock }).start();
  expect(
    Object.keys(actorA.system.getSnapshot()._scheduledTimers)
  ).toHaveLength(1);
  const wrongKey = {
    event: {
      type: 'xstate.timeout.actor',
      actorId: 'worker',
      sessionId: 'wrong:session'
    }
  };
  actorA.system.cancelTimer(actorA, wrongKey);
  expect(
    Object.keys(actorA.system.getSnapshot()._scheduledTimers)
  ).toHaveLength(1);
  clock.increment(1000);
  expect(actorA.getSnapshot().value).toBe('timedOut');
  actorA.stop();

  const actorB = createActor(machine, { clock }).start();
  const liveSessionId = actorB.getSnapshot().children.worker!.sessionId;
  const liveKey = {
    event: {
      type: 'xstate.timeout.actor',
      actorId: 'worker',
      sessionId: liveSessionId
    }
  };
  actorB.system.cancelTimer(actorB, liveKey);
  expect(actorB.system.getSnapshot()._scheduledTimers).toEqual({});
  clock.increment(1000);
  expect(actorB.getSnapshot().value).toBe('working');
  actorB.stop();
});

it('distinguishes JSON-colliding values while matching reconstructed nested payloads in direct core cancellation', () => {
  const clock = new SimulatedClock();
  const received: unknown[] = [];
  const logic = {
    initialTransition: (): [
      {
        status: 'active';
        context: undefined;
        output: undefined;
        error: undefined;
      },
      never[]
    ] => [
      {
        status: 'active',
        context: undefined,
        output: undefined,
        error: undefined
      },
      []
    ],
    transition: (snapshot: any, event: any): [any, never[]] => {
      received.push(event);
      return [snapshot, []];
    },
    getInitialSnapshot: () => ({
      status: 'active' as const,
      context: undefined,
      output: undefined,
      error: undefined
    }),
    getPersistedSnapshot: (snapshot: any) => snapshot
  };

  const cases = [
    {
      scheduled: { type: 'PING', v: Number.NaN },
      cancel: { type: 'PING', v: null }
    },
    {
      scheduled: { type: 'PING', v: Number.POSITIVE_INFINITY },
      cancel: { type: 'PING', v: null }
    },
    {
      scheduled: { type: 'PING', meta: { v: Number.NaN } },
      cancel: { type: 'PING', meta: { v: null } }
    },
    {
      scheduled: { type: 'PING', meta: { v: Number.POSITIVE_INFINITY } },
      cancel: { type: 'PING', meta: { v: null } }
    },
    {
      scheduled: { type: 'PING', list: [Number.NaN] },
      cancel: { type: 'PING', list: [null] }
    }
  ];

  for (const { scheduled, cancel } of cases) {
    received.length = 0;
    const actor = createActor(logic, { clock }).start();
    actor.system.scheduleTimer(actor, { event: scheduled as any }, 100);
    expect(
      Object.keys(actor.system.getSnapshot()._scheduledTimers)
    ).toHaveLength(1);

    actor.system.cancelTimer(actor, { event: cancel as any });
    expect(
      Object.keys(actor.system.getSnapshot()._scheduledTimers)
    ).toHaveLength(1);

    clock.increment(100);
    expect(received).toHaveLength(1);
    expect((received[0] as any).type).toBe('xstate.timer');
    actor.stop();
  }

  received.length = 0;
  const actor = createActor(logic, { clock }).start();
  actor.system.scheduleTimer(
    actor,
    { event: { type: 'DIRECT', meta: { a: 1, b: [2, 3] } } as any },
    100
  );
  actor.system.cancelTimer(actor, {
    event: { type: 'DIRECT', meta: { b: [2, 3], a: 1 } } as any
  });
  expect(actor.system.getSnapshot()._scheduledTimers).toEqual({});
  clock.increment(100);
  expect(received).toEqual([]);
  actor.stop();
});

it('cancels a timer when both transitions are computed before executing effects', () => {
  vi.useFakeTimers();
  try {
    const machine = createMachine({
      initial: 'idle',
      states: {
        idle: { on: { START: { target: 'waiting' } } },
        waiting: {
          after: { 1000: { target: 'done' } },
          on: { CANCEL: { target: 'done' } }
        },
        done: {}
      }
    });
    const [idle] = initialTransition(machine);
    const [waiting, schedule] = transition(machine, idle, { type: 'START' });
    const [, cancel] = transition(machine, waiting, { type: 'CANCEL' });
    const count = vi.getTimerCount();
    schedule.forEach((effect) => void effect.exec());
    expect(vi.getTimerCount()).toBe(count + 1);
    cancel.forEach((effect) => void effect.exec());
    expect(vi.getTimerCount()).toBe(count);
  } finally {
    vi.useRealTimers();
  }
});
