import {
  _hotSwapActorLogic,
  createActor,
  createMachine,
  SimulatedClock,
  transition
} from '../src';
import { getAdjacencyMap } from '../src/graph/adjacency.ts';
import { restoreActor } from '../src/persist/index.ts';

const worker = createMachine({
  on: {
    fail: () => {
      throw new Error('failed');
    }
  }
});

describe.each([false, true])('invoke deadlines (restore: %s)', (restore) => {
  it.each([
    'running',
    'cancel',
    'slot',
    'other',
    'entry stop',
    'entry replace'
  ])('keeps a deadline only for the original child: %s', (mode) => {
    const clock = new SimulatedClock();
    const fired = vi.fn();
    const input = vi.fn(() => ({}));
    const machine = createMachine({
      actors: { worker },
      invoke: {
        id: 'slot',
        src: 'worker',
        input,
        timeout: 50,
        onTimeout: () => {
          fired();
          return {};
        }
      },
      entry: ({ children }, enq) => {
        if (mode === 'entry stop' || mode === 'entry replace')
          enq.stop(children.slot);
        if (mode === 'entry replace') enq.spawn('worker', { id: 'slot' });
      },
      on: {
        cancel: ({ children }, enq) => {
          enq.stop(children.slot);
          if (mode === 'slot' || mode === 'other')
            enq.spawn('worker', { id: mode });
        },
        tick: () => ({})
      }
    });
    let actor = createActor(machine, { clock }).start();
    if (['cancel', 'slot', 'other'].includes(mode))
      actor.send({ type: 'cancel' });
    const running = mode === 'running';
    const ids =
      mode === 'cancel' || mode === 'entry stop'
        ? []
        : [mode === 'other' ? 'other' : 'slot'];
    const persisted = JSON.parse(JSON.stringify(actor.getPersistedSnapshot()));
    expect(Object.keys(actor.getSnapshot().children)).toEqual(ids);
    expect.soft(actor.getSnapshot().timers).toHaveLength(Number(running));
    expect.soft(persisted.timers).toHaveLength(Number(running));

    if (restore) {
      actor.stop();
      actor = restoreActor(machine, persisted, { clock }).start();
    }
    const child = actor.getSnapshot().children[ids[0]];
    clock.increment(20);
    actor.send({ type: 'tick' });
    clock.increment(29);
    expect(fired).not.toHaveBeenCalled();
    clock.increment(2);
    expect(fired).toHaveBeenCalledTimes(Number(running));
    expect(input).toHaveBeenCalledTimes(1);
    expect(Object.keys(actor.getSnapshot().children)).toEqual(ids);
    if (ids.length) {
      expect(actor.getSnapshot().children[ids[0]]).toBe(child);
      expect(child!.getSnapshot().status).toBe('active');
    }
    actor.stop();
  });

  it.each(['ancestor', 'declined', 'local', 'replace'])(
    'retires the deadline on %s error handling',
    (mode) => {
      const clock = new SimulatedClock();
      const fired = vi.fn();
      const caught = vi.fn();
      const machine = createMachine({
        initial: 'working',
        actors: { worker },
        onError: (_, enq) => {
          if (mode === 'replace') enq.spawn('worker', { id: 'slot' });
          caught('ancestor');
          return {};
        },
        states: {
          working: {
            invoke: {
              id: 'slot',
              src: worker,
              timeout: 50,
              onTimeout: () => {
                fired();
              },
              onError:
                mode === 'ancestor'
                  ? undefined
                  : () => {
                      if (mode !== 'local') return;
                      caught('local');
                      return {};
                    }
            }
          }
        }
      });
      let actor = createActor(machine, { clock }).start();
      actor.getSnapshot().children.slot!.send({ type: 'fail' });
      const data = JSON.parse(JSON.stringify(actor.getPersistedSnapshot()));
      expect.soft(data.timers).toEqual([]);
      if (restore) {
        actor.stop();
        actor = restoreActor(machine, data, { clock }).start();
      }
      if (mode === 'replace') {
        expect(actor.getSnapshot().children.slot!.getSnapshot().status).toBe(
          'active'
        );
      } else {
        expect(actor.getSnapshot().children.slot).toBeUndefined();
      }
      expect.soft(actor.getSnapshot().timers).toEqual([]);
      clock.increment(51);
      expect(actor.getSnapshot().status).toBe('active');
      expect(actor.getSnapshot().value).toBe('working');
      expect(caught).toHaveBeenCalledExactlyOnceWith(
        mode === 'local' ? 'local' : 'ancestor'
      );
      expect(fired).not.toHaveBeenCalled();
      actor.stop();
    }
  );
});

it.each(['empty', 'spawn later', 'different source'])(
  'discards an old unbound deadline on restore: %s',
  (mode) => {
    const clock = new SimulatedClock();
    const fired = vi.fn();
    const other = vi.fn();
    const machine = createMachine({
      actors: { worker, replacement: worker.provide({}) },
      initial: 'working',
      on: {
        'xstate.timeout.actor': () => {
          fired('parent');
        },
        spawn: (_, enq) => {
          enq.spawn('worker', { id: 'slot' });
        }
      },
      states: {
        working: {
          after: {
            60: () => {
              other();
            }
          },
          invoke: {
            id: 'slot',
            src: 'worker',
            timeout: 50,
            onTimeout: () => {
              fired('child');
            }
          }
        }
      }
    });
    const original = createActor(machine, { clock }).start();
    const legacy = JSON.parse(JSON.stringify(original.getPersistedSnapshot()));
    original.stop();
    if (mode === 'different source') legacy.children.slot.src = 'replacement';
    else delete legacy.children.slot;
    const actor = restoreActor(machine, legacy, { clock }).start();
    expect.soft(actor.getSnapshot().timers).toHaveLength(1);
    if (mode === 'spawn later') actor.send({ type: 'spawn' });
    clock.increment(61);
    expect(other).toHaveBeenCalledOnce();
    expect(fired).not.toHaveBeenCalled();
    if (mode !== 'empty')
      expect(actor.getSnapshot().children.slot!.getSnapshot().status).toBe(
        'active'
      );
    actor.stop();
  }
);

it('ignores a queued firing after reentry and keeps the new deadline', () => {
  const clock = new SimulatedClock();
  const fired = vi.fn();
  const machine = createMachine({
    initial: 'working',
    states: {
      working: {
        invoke: {
          id: 'slot',
          src: worker,
          timeout: 50,
          onTimeout: () => {
            fired();
          }
        },
        on: {
          restart: { target: 'working', reenter: true },
          queue: ({ self }, enq) =>
            enq(() => {
              self.send({ type: 'restart' });
              clock.increment(50);
            })
        }
      }
    }
  });
  const actor = createActor(machine, { clock }).start();
  const child = actor.getSnapshot().children.slot;
  actor.send({ type: 'queue' });
  expect(actor.getSnapshot().children.slot).not.toBe(child);
  clock.increment(49);
  expect(fired).not.toHaveBeenCalled();
  clock.increment(1);
  expect(fired).toHaveBeenCalledOnce();
  actor.stop();
});

it('allows synthetic timeouts in a resolved state without a child', () => {
  const machine = createMachine({
    initial: 'working',
    states: {
      working: {
        invoke: {
          id: 'slot',
          src: worker,
          timeout: 50,
          onTimeout: { target: 'expired' }
        }
      },
      expired: {}
    }
  });
  const fromState = machine.resolveState({ value: 'working' });
  const event = { type: 'xstate.timeout.actor', actorId: 'slot' };
  expect(transition(machine, fromState, event)[0].value).toBe('expired');
  expect(
    Object.values(getAdjacencyMap(machine, { fromState })).map(
      (node) => node.state.value
    )
  ).toContain('expired');
});

it('propagates an unhandled failure from a timed invocation', () => {
  const machine = createMachine({
    invoke: { id: 'slot', src: worker, timeout: 50, onTimeout: () => {} }
  });
  const actor = createActor(machine, { clock: new SimulatedClock() });
  const error = vi.fn();
  actor.subscribe({ error });
  actor.start();
  actor.getSnapshot().children.slot!.send({ type: 'fail' });
  expect(error).toHaveBeenCalledExactlyOnceWith(new Error('failed'));
  expect(actor.getSnapshot().status).toBe('error');
  expect(actor.getSnapshot().timers).toEqual([]);
});

it('keeps the second region’s child and deadline when the first region exits', () => {
  const clock = new SimulatedClock();
  const fired = vi.fn();
  const invoke = (region: string) =>
    ({
      id: 'slot',
      src: 'worker',
      timeout: 50,
      onTimeout: () => {
        fired(region);
        return {};
      }
    }) as const;
  const machine = createMachine({
    actors: {
      worker: createMachine({
        initial: 'busy',
        states: {
          busy: { on: { finish: { target: 'done' } } },
          done: { type: 'final' }
        }
      })
    },
    type: 'parallel',
    states: {
      first: {
        initial: 'working',
        states: {
          working: {
            invoke: invoke('first'),
            on: { leave: { target: 'idle' } }
          },
          idle: {}
        }
      },
      second: {
        initial: 'idle',
        states: {
          idle: { on: { begin: { target: 'working' } } },
          working: { invoke: invoke('second') }
        }
      }
    }
  });
  const actor = createActor(machine, { clock }).start();
  actor.getSnapshot().children.slot!.send({ type: 'finish' });
  expect(actor.getSnapshot().timers).toHaveLength(0);
  actor.send({ type: 'begin' });
  const child = actor.getSnapshot().children.slot!;
  clock.increment(20);
  actor.send({ type: 'leave' });
  expect(actor.getSnapshot().children.slot).toBe(child);
  expect(child.getSnapshot().status).toBe('active');
  clock.increment(29);
  expect(fired).not.toHaveBeenCalled();
  clock.increment(1);
  expect(fired).toHaveBeenCalledExactlyOnceWith('second');
  actor.stop();
});

it('keeps the timeout when a pending deadline prevents a child restart', () => {
  const clock = new SimulatedClock();
  const fired = vi.fn();
  const parent = (restart: boolean) =>
    createMachine({
      actors: { worker: restart ? worker.provide({}) : worker },
      on: {
        'xstate.timeout.actor': () => {
          fired('parent');
        }
      },
      initial: 'working',
      states: {
        working: {
          invoke: {
            id: 'slot',
            src: 'worker',
            timeout: 50,
            onTimeout: () => {
              fired('child');
            }
          }
        }
      }
    });
  const actor = createActor(parent(false), { clock }).start();
  const first = actor.getSnapshot().children.slot;
  expect(_hotSwapActorLogic(actor, parent(true))).toBe(false);
  expect(actor.getSnapshot().children.slot).toBe(first);
  expect(actor.getPersistedSnapshot()).toMatchObject({
    timers: [expect.anything()]
  });
  clock.increment(49);
  expect(fired).not.toHaveBeenCalled();
  clock.increment(1);
  expect(fired.mock.calls).toEqual([['child'], ['parent']]);
  actor.stop();
});

it.each([
  ['inline to registered', false],
  ['registered to inline', false],
  ['registered to inline', true]
] as const)(
  'keeps the original deadline from %s (simulate: %s)',
  (direction, simulate) => {
    const initiallyRegistered = direction === 'registered to inline';
    const simulated = new SimulatedClock();
    const clock = {
      setTimeout: simulated.setTimeout.bind(simulated),
      clearTimeout: simulated.clearTimeout.bind(simulated)
    };
    const now = vi
      .spyOn(Date, 'now')
      .mockImplementation(() => 10000 + simulated.now());
    const fired = vi.fn();
    const parent = (registered: boolean) =>
      createMachine({
        actors: { worker },
        initial: 'working',
        states: {
          working: {
            invoke: {
              id: 'slot',
              src: registered ? 'worker' : worker,
              timeout: 50,
              onTimeout: () => {
                fired();
                return { target: 'expired' };
              }
            }
          },
          expired: {}
        }
      });
    let actor = createActor(parent(initiallyRegistered), {
      clock,
      simulate
    }).start();
    try {
      const updated = parent(!initiallyRegistered);
      for (let i = 0; i < 2; i++) {
        simulated.increment(10);
        const data = JSON.parse(JSON.stringify(actor.getPersistedSnapshot()));
        if (initiallyRegistered) {
          expect(data.children.slot.src).toBe('worker');
          expect(data.children.slot.invoked).toBe(simulate ? true : undefined);
        } else {
          expect(data.children.slot).not.toHaveProperty('src');
        }
        actor.stop();
        actor = restoreActor(updated, data, { clock, simulate }).start();
        expect(actor.getSnapshot().children.slot!.getSnapshot().status).toBe(
          'active'
        );
        const { children, timers } = actor.getSnapshot();
        expect(timers).toHaveLength(1);
        expect(timers[0].event).toMatchObject({
          actorId: 'slot',
          sessionId: children.slot!.sessionId
        });
      }
      simulated.increment(29);
      expect(fired).not.toHaveBeenCalled();
      simulated.increment(1);
      expect(actor.getSnapshot().value).toBe('expired');
      expect(fired).toHaveBeenCalledOnce();
    } finally {
      actor.stop();
      now.mockRestore();
    }
  }
);

it.each(['alias', 'unrelated inline'] as const)(
  'compares registered logic when the current source is an %s',
  (mode) => {
    const clock = new SimulatedClock();
    const fired = vi.fn();
    const invocation = {
      id: 'slot',
      timeout: 50,
      onTimeout: () => {
        fired();
      }
    } as const;
    const parent = (original: boolean) =>
      createMachine({
        actors: { worker, alias: worker },
        invoke: original
          ? { ...invocation, src: 'worker' }
          : mode === 'alias'
            ? { ...invocation, src: 'alias' }
            : { ...invocation, src: worker.provide({}) }
      });
    const original = createActor(parent(true), {
      clock,
      simulate: true
    }).start();
    if (mode === 'alias') {
      const child = original.getSnapshot().children.slot;
      expect(_hotSwapActorLogic(original, parent(false))).toBe(true);
      expect(original.getSnapshot().children.slot).toBe(child);
    }
    const data = JSON.parse(JSON.stringify(original.getPersistedSnapshot()));
    original.stop();
    expect(data.children.slot).toMatchObject({ src: 'worker', invoked: true });
    const actor = restoreActor(parent(false), data, {
      clock,
      simulate: true
    }).start();
    expect(actor.getSnapshot().children.slot!.getSnapshot().status).toBe(
      'active'
    );
    expect(actor.getSnapshot().timers).toHaveLength(mode === 'alias' ? 1 : 0);
    clock.increment(51);
    expect(fired).toHaveBeenCalledTimes(mode === 'alias' ? 1 : 0);
    actor.stop();
  }
);

it.each([false, true])(
  'requires an own child for a restored toString deadline (present: %s)',
  (present) => {
    const clock = new SimulatedClock();
    const fired = vi.fn();
    const machine = createMachine({
      actors: { worker },
      invoke: {
        id: 'toString',
        src: () => 'worker' as const,
        timeout: 50,
        onTimeout: () => {
          fired();
          return {};
        }
      }
    });
    const original = createActor(machine, { clock }).start();
    const data = JSON.parse(JSON.stringify(original.getPersistedSnapshot()));
    original.stop();
    if (!present) delete data.children.toString;
    const actor = restoreActor(machine, data, { clock }).start();
    expect(Object.hasOwn(actor.getSnapshot().children, 'toString')).toBe(
      present
    );
    expect.soft(actor.getSnapshot().timers).toHaveLength(Number(present));
    clock.increment(51);
    expect(fired).toHaveBeenCalledTimes(Number(present));
    actor.stop();
  }
);

it('preserves a timed invocation while entry replaces another child', () => {
  const clock = new SimulatedClock();
  const fired = vi.fn();
  const machine = createMachine({
    actors: { worker },
    invoke: [
      { id: 'other', src: 'worker' },
      {
        id: 'slot',
        src: 'worker',
        timeout: 50,
        onTimeout: () => {
          fired();
        }
      }
    ],
    entry: ({ children }, enq) => {
      enq.stop(children.other);
      enq.spawn('worker', { id: 'other' });
    }
  });
  const actor = createActor(machine, { clock }).start();
  clock.increment(50);
  expect(fired).toHaveBeenCalledOnce();
  expect(actor.getSnapshot().children.other!.getSnapshot().status).toBe(
    'active'
  );
  actor.stop();
});
