import {
  _hotSwapActorLogic,
  createActor,
  createMachine,
  SimulatedClock,
  transition,
  type AnyActorRef
} from '../src';
import { restoreActor } from '../src/persist/index.ts';

const worker = createMachine({
  initial: 'running',
  states: {
    running: { on: { finish: { target: 'done' } } },
    done: { type: 'final' }
  }
});

function createParent(replacementId: string) {
  return createMachine({
    actors: { worker },
    initial: 'inside',
    states: {
      inside: {
        invoke: { id: 'slot', src: 'worker' },
        on: {
          replace: ({ children }, enq) => {
            enq.stop(children.slot);
            enq.spawn('worker', { id: replacementId });
          },
          leave: { target: 'outside' }
        }
      },
      outside: {}
    }
  });
}

it.each(['slot', 'other'])(
  'keeps a replacement spawned at %s on exit',
  (id) => {
    const parent = createParent(id);
    const actor = createActor(parent).start();
    const original = actor.getSnapshot().children.slot!;
    actor.send({ type: 'replace' });
    const replacement = actor.getSnapshot().children[id]!;
    expect(original.getSnapshot().status).toBe('stopped');
    expect(replacement).not.toBe(original);
    actor.send({ type: 'leave' });
    expect(actor.getSnapshot().value).toBe('outside');
    expect(actor.getSnapshot().children[id]).toBe(replacement);
    expect(replacement.getSnapshot().status).toBe('active');
    actor.stop();
    expect(replacement.getSnapshot().status).toBe('stopped');
  }
);

describe.each(['restart', 'back'])(
  'reusing the invocation ID on %s',
  (event) => {
    function prepareReentry(stopReplacement: boolean) {
      const parent = createMachine({
        actors: { worker },
        initial: 'inside',
        states: {
          inside: {
            invoke: { id: 'slot', src: 'worker' },
            on: {
              replace: ({ children }, enq) => {
                enq.stop(children.slot);
                enq.spawn('worker', { id: 'slot' });
              },
              restart: ({ children }, enq) => {
                if (stopReplacement) enq.stop(children.slot);
                return { target: 'inside', reenter: true };
              },
              leave: { target: 'outside' }
            }
          },
          outside: {
            on: {
              back: ({ children }, enq) => {
                if (stopReplacement) enq.stop(children.slot);
                return { target: 'inside' };
              }
            }
          }
        }
      });
      const actor = createActor(parent).start();
      const original = actor.getSnapshot().children.slot!;
      actor.send({ type: 'replace' });
      const replacement = actor.getSnapshot().children.slot!;
      expect(replacement).not.toBe(original);
      if (event === 'back') {
        actor.send({ type: 'leave' });
        expect(actor.getSnapshot().value).toBe('outside');
        expect(actor.getSnapshot().children.slot).toBe(replacement);
      }
      expect(replacement.getSnapshot().status).toBe('active');
      return { actor, replacement };
    }

    it('reports the duplicate ID while the replacement is running', () => {
      const { actor } = prepareReentry(false);
      const error = vi.fn();
      actor.subscribe({ error });
      actor.send({ type: event });
      expect(actor.getSnapshot().status).toBe('error');
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringMatching(/id 'slot'.*already in use/)
        })
      );
    });

    it('starts a fresh invocation when the transition stops the replacement', () => {
      const { actor, replacement } = prepareReentry(true);
      actor.send({ type: event });
      expect(actor.getSnapshot().status).toBe('active');
      expect(actor.getSnapshot().value).toBe('inside');
      expect(replacement.getSnapshot().status).toBe('stopped');
      const fresh = actor.getSnapshot().children.slot!;
      expect(fresh).not.toBe(replacement);
      expect(fresh.getSnapshot().status).toBe('active');
      actor.stop();
    });
  }
);

it('keeps a replacement spawned by the exit action', () => {
  let replacement: AnyActorRef | undefined;
  const parent = createMachine({
    actors: { worker },
    initial: 'inside',
    states: {
      inside: {
        invoke: { id: 'slot', src: 'worker' },
        exit: ({ children }, enq) => {
          enq.stop(children.slot);
          replacement = enq.spawn('worker', { id: 'slot' });
        },
        on: { leave: { target: 'outside' } }
      },
      outside: {}
    }
  });
  const actor = createActor(parent).start();
  actor.send({ type: 'leave' });
  expect(actor.getSnapshot().children.slot).toBe(replacement);
  expect(replacement?.getSnapshot().status).toBe('active');
  actor.stop();
  expect(replacement?.getSnapshot().status).toBe('stopped');
});

it('keeps a child spawned with the same ID on completion', () => {
  const parent = createMachine({
    actors: { worker },
    initial: 'inside',
    states: {
      inside: {
        invoke: {
          id: 'slot',
          src: 'worker',
          onDone: (_, enq) => {
            enq.spawn('worker', { id: 'slot' });
          }
        },
        on: { leave: { target: 'outside' } }
      },
      outside: {}
    }
  });
  const actor = createActor(parent).start();
  const original = actor.getSnapshot().children.slot!;
  original.send({ type: 'finish' });
  const replacement = actor.getSnapshot().children.slot!;
  expect(replacement).not.toBe(original);
  actor.send({ type: 'leave' });
  expect(actor.getSnapshot().children.slot).toBe(replacement);
  expect(replacement.getSnapshot().status).toBe('active');
  actor.stop();
});

describe.each([false, true])(
  'hot swap with changed worker logic: %s',
  (changed) => {
    it.each(['invoke', 'slot', 'other'])(
      'preserves ownership on exit for %s',
      (kind) => {
        const parent = createParent(kind);
        const actor = createActor(parent).start();
        if (kind !== 'invoke') actor.send({ type: 'replace' });
        const id = kind === 'other' ? 'other' : 'slot';
        const before = actor.getSnapshot().children[id]!;
        const updated = parent.provide({
          actors: { worker: changed ? worker.provide({}) : worker }
        });
        expect(_hotSwapActorLogic(actor, updated)).toBe(true);
        const child = actor.getSnapshot().children[id]!;
        if (changed) {
          expect(child).not.toBe(before);
          expect(before.getSnapshot().status).toBe('stopped');
        } else {
          expect(child).toBe(before);
        }
        expect(child.getSnapshot().status).toBe('active');
        actor.send({ type: 'leave' });
        expect(actor.getSnapshot().value).toBe('outside');
        if (kind === 'invoke') {
          expect(actor.getSnapshot().children.slot).toBeUndefined();
          expect(child.getSnapshot().status).toBe('stopped');
        } else {
          expect(actor.getSnapshot().children[id]).toBe(child);
          expect(child.getSnapshot().status).toBe('active');
        }
        actor.stop();
        expect(child.getSnapshot().status).toBe('stopped');
      }
    );
  }
);

function parallelParent(
  layout: 'same' | 'nested' | 'ambiguous' = 'same',
  restart = false,
  onTimeout?: (region: string) => void,
  timeSecond = true,
  stopOnEntry = false
) {
  const invocation = (region: string) =>
    ({
      id: 'slot',
      src: 'worker',
      ...(onTimeout &&
        (timeSecond || region === 'first') && {
          timeout: 100,
          onTimeout: () => {
            onTimeout(region);
          }
        })
    }) as const;
  const sub = { invoke: invocation('second') };
  const layouts = {
    same: sub,
    nested: { initial: 'sub', states: { sub } },
    ambiguous: { type: 'parallel' as const, states: { left: sub, right: sub } }
  };
  return createMachine({
    actors: { worker: restart ? worker.provide({}) : worker },
    type: 'parallel',
    on: timeSecond
      ? undefined
      : {
          'xstate.timeout.actor': () => {
            onTimeout?.('root');
          }
        },
    states: {
      first: {
        initial: 'running',
        states: {
          running: {
            invoke: invocation('first'),
            entry: ({ children }, enq) => {
              if (stopOnEntry) enq.stop(children.slot);
            },
            on: {
              halt: ({ children }, enq) => {
                enq.stop(children.slot);
              },
              leave: { target: 'idle' }
            }
          },
          idle: {}
        }
      },
      second: {
        initial: 'idle',
        states: {
          idle: { on: { start: { target: 'running' } } },
          running: {
            ...layouts[layout],
            on: { stop: { target: 'idle' } }
          }
        }
      }
    }
  });
}

function startSecond(
  clock?: SimulatedClock,
  onTimeout?: (region: string) => void
) {
  const actor = createActor(parallelParent('same', false, onTimeout), {
    clock
  }).start();
  actor.getSnapshot().children.slot!.send({ type: 'finish' });
  actor.send({ type: 'start' });
  return actor;
}

it.each([
  ['none', false],
  ['same', false],
  ['same', true],
  ['nested', false],
  ['nested', true]
] as const)(
  'stops only the owning region’s invocation (layout: %s, restart: %s)',
  (layout, restart) => {
    const actor = startSecond();
    const before = actor.getSnapshot().children.slot!;
    if (layout !== 'none') {
      expect(_hotSwapActorLogic(actor, parallelParent(layout, restart))).toBe(
        true
      );
    }
    const second = actor.getSnapshot().children.slot!;
    expect(second === before).toBe(!restart);
    actor.send({ type: 'leave' });
    expect(actor.getSnapshot().children.slot).toBe(second);
    expect(second.getSnapshot().status).toBe('active');
    actor.send({ type: 'stop' });
    expect(second.getSnapshot().status).toBe('stopped');
    expect(actor.getSnapshot().children.slot).toBeUndefined();
    actor.stop();
  }
);

it('leaves the running machine intact when a moved invocation has two possible owners', () => {
  const actor = startSecond();
  const before = actor.getSnapshot();
  const child = before.children.slot!;
  expect(_hotSwapActorLogic(actor, parallelParent('ambiguous', true))).toBe(
    false
  );
  expect(actor.getSnapshot()).toBe(before);
  actor.send({ type: 'leave' });
  expect(actor.getSnapshot().children.slot).toBe(child);
  expect(child.getSnapshot().status).toBe('active');
  actor.send({ type: 'stop' });
  expect(child.getSnapshot().status).toBe('stopped');
  actor.stop();
});

it.each([
  ['live', false],
  ['live', true],
  ['restored after halt', false],
  ['restored after halt', true],
  ['restored after entry stop', false],
  ['restored after entry stop', true]
] as const)(
  'cancels only the previous session’s deadline on exit (%s, second timed: %s)',
  (scenario, timed) => {
    const clock = new SimulatedClock();
    const fired = vi.fn();
    const stopOnEntry = scenario === 'restored after entry stop';
    const machine = parallelParent('same', false, fired, timed, stopOnEntry);
    let actor = createActor(machine, { clock }).start();
    clock.increment(20);
    if (!stopOnEntry) actor.send({ type: 'halt' });
    if (scenario !== 'live') {
      const persisted = JSON.parse(
        JSON.stringify(actor.getPersistedSnapshot())
      );
      actor.stop();
      actor = restoreActor(machine, persisted, { clock }).start();
      expect(actor.getSnapshot().children.slot).toBeUndefined();
      expect(actor.getSnapshot().timers[0].event).not.toHaveProperty(
        'sessionId'
      );
    }
    actor.send({ type: 'start' });
    const before = actor.getSnapshot();
    const child = before.children.slot!;
    expect(before.timers).toHaveLength(1);
    if (timed) {
      expect(before.timers[0].event).toHaveProperty(
        'sessionId',
        child.sessionId
      );
    }
    const [next, effects] = transition(machine, before, { type: 'leave' });
    expect(next.children.slot).toBe(child);
    expect(next.timers).toHaveLength(timed ? 1 : 0);
    expect(effects.map((effect) => effect.type)).toEqual(
      timed ? [] : ['@xstate.cancel']
    );
    actor.send({ type: 'leave' });
    expect(actor.getSnapshot().children.slot).toBe(child);
    expect(child.getSnapshot().status).toBe('active');
    expect(actor.getSnapshot().timers).toHaveLength(timed ? 1 : 0);
    if (timed) {
      clock.increment(99);
      expect(fired).not.toHaveBeenCalled();
      clock.increment(1);
      expect(fired).toHaveBeenCalledExactlyOnceWith('second');
    }
    actor.send({ type: 'stop' });
    expect(actor.getSnapshot().timers).toHaveLength(0);
    if (!timed) {
      clock.increment(100);
      expect(fired).not.toHaveBeenCalled();
    }
    expect(child.getSnapshot().status).toBe('stopped');
    actor.stop();
  }
);

it.each(['same', 'nested'] as const)(
  'preserves exit effects on the original snapshot after a %s hot swap',
  (layout) => {
    const fired = vi.fn();
    const machine = parallelParent('same', false, fired);
    const actor = createActor(machine, { clock: new SimulatedClock() }).start();
    actor.getSnapshot().children.slot!.send({ type: 'finish' });
    actor.send({ type: 'start' });
    const original = actor.getSnapshot();
    const child = original.children.slot!;
    const checkExit = () => {
      const [next, effects] = transition(machine, original, { type: 'stop' });
      expect(next.children.slot).toBeUndefined();
      expect(next.timers).toHaveLength(0);
      expect(effects.map((effect) => effect.type)).toEqual([
        '@xstate.cancel',
        '@xstate.stop'
      ]);
    };
    checkExit();
    expect(
      _hotSwapActorLogic(actor, parallelParent(layout, false, fired))
    ).toBe(true);
    expect(actor.getSnapshot().children.slot).toBe(child);
    checkExit();
    actor.send({ type: 'stop' });
    expect(actor.getSnapshot().timers).toHaveLength(0);
    expect(child.getSnapshot().status).toBe('stopped');
    actor.stop();
  }
);

it('preserves the original invocation deadline when a different region exits', () => {
  const clock = new SimulatedClock();
  const fired = vi.fn();
  const actor = startSecond(clock, fired);
  const child = actor.getSnapshot().children.slot!;
  clock.increment(40);
  actor.send({ type: 'leave' });
  expect(actor.getSnapshot().children.slot).toBe(child);
  clock.increment(59);
  expect(fired).not.toHaveBeenCalled();
  clock.increment(1);
  expect(fired).toHaveBeenCalledExactlyOnceWith('second');
  clock.increment(100);
  expect(fired).toHaveBeenCalledTimes(1);
  actor.stop();
});

it('cancels the invocation deadline when its owner exits', () => {
  const clock = new SimulatedClock();
  const fired = vi.fn();
  const actor = startSecond(clock, fired);
  const child = actor.getSnapshot().children.slot!;
  clock.increment(40);
  actor.send({ type: 'stop' });
  expect(child.getSnapshot().status).toBe('stopped');
  expect(actor.getSnapshot().timers).toHaveLength(0);
  clock.increment(100);
  expect(fired).not.toHaveBeenCalled();
  actor.stop();
});

it.each(['change state ID', 'move invoke into a substate'])(
  'stops a retained invocation after hot swap: %s',
  (edit) => {
    const invoke = { id: 'slot', src: 'worker' } as const;
    const updated =
      edit === 'change state ID'
        ? { id: 'custom', invoke }
        : { initial: 'sub', states: { sub: { invoke } } };
    const makeParent = (inside: typeof updated | { invoke: typeof invoke }) =>
      createMachine({
        actors: { worker },
        initial: 'inside',
        states: {
          inside: {
            ...inside,
            on: { leave: { target: 'outside' } }
          },
          outside: { on: { back: { target: 'inside' } } }
        }
      });
    const actor = createActor(makeParent({ invoke })).start();
    const original = actor.getSnapshot().children.slot!;
    expect(_hotSwapActorLogic(actor, makeParent(updated))).toBe(true);
    expect(actor.getSnapshot().children.slot).toBe(original);
    actor.send({ type: 'leave' });
    expect(actor.getSnapshot().value).toBe('outside');
    expect(actor.getSnapshot().children.slot).toBeUndefined();
    expect(original.getSnapshot().status).toBe('stopped');
    actor.send({ type: 'back' });
    expect(actor.getSnapshot().status).toBe('active');
    const fresh = actor.getSnapshot().children.slot!;
    expect(fresh).not.toBe(original);
    expect(fresh.getSnapshot().status).toBe('active');
    actor.stop();
  }
);

it('keeps a context spawn when hot swap adds an invoke with its ID', () => {
  const parent = createMachine({
    actors: { worker },
    context: ({ spawn, actors }) => ({
      ref: spawn(actors.worker, { id: 'slot' })
    }),
    initial: 'inside',
    states: { inside: {} }
  });
  const actor = createActor(parent).start();
  const child = actor.getSnapshot().children.slot!;
  const updated = createMachine({
    actors: { worker },
    initial: 'inside',
    states: {
      inside: {
        invoke: { id: 'slot', src: 'worker' },
        on: { leave: { target: 'outside' } }
      },
      outside: {}
    }
  });
  expect(_hotSwapActorLogic(actor, updated)).toBe(true);
  expect(actor.getSnapshot().children.slot).toBe(child);
  actor.send({ type: 'leave' });
  expect(actor.getSnapshot().children.slot).toBe(child);
  expect(child.getSnapshot().status).toBe('active');
  actor.stop();
});

it.each([false, true])(
  'rejects a return that would change an earlier snapshot’s invoke owner (timed: %s)',
  (timed) => {
    const clock = new SimulatedClock();
    const fired = vi.fn();
    const invoke = {
      id: 'slot',
      src: 'worker',
      ...(timed && {
        timeout: 100,
        onTimeout: () => {
          fired();
        }
      })
    } as const;
    const companion = worker.provide({});
    const make = (layout: 'both' | 'parent' | 'nested') =>
      createMachine({
        actors: { worker, companion: layout === 'both' ? companion : worker },
        invoke: { id: 'other', src: 'companion' },
        initial: 'inside',
        states: {
          inside: {
            ...(layout !== 'nested' && { invoke }),
            initial: 'idle',
            states: {
              idle: { on: { go: { target: 'sub' } } },
              sub: layout === 'parent' ? {} : { invoke }
            },
            on: { leave: { target: 'outside' } }
          },
          outside: {}
        }
      });
    const original = make('both');
    const actor = createActor(original, { clock }).start();
    const saved = actor.getSnapshot();
    const slot = saved.children.slot!;
    const checkReplay = () => {
      const [next, effects] = transition(original, saved, { type: 'leave' });
      expect(next.children.slot).toBeUndefined();
      expect(next.timers).toHaveLength(0);
      expect(effects.map((effect) => effect.type)).toEqual(
        timed ? ['@xstate.cancel', '@xstate.stop'] : ['@xstate.stop']
      );
    };
    checkReplay();
    expect(_hotSwapActorLogic(actor, make('parent'))).toBe(true);
    actor.send({ type: 'go' });
    expect(_hotSwapActorLogic(actor, make('nested'))).toBe(true);
    const before = actor.getSnapshot();
    expect(before.children.slot).toBe(slot);
    expect(_hotSwapActorLogic(actor, original)).toBe(false);
    checkReplay();
    expect(actor.getSnapshot()).toBe(before);
    expect(before.children.other!.getSnapshot().status).toBe('active');
    expect(slot.getSnapshot().status).toBe('active');
    expect(before.timers).toHaveLength(timed ? 1 : 0);
    actor.send({ type: 'leave' });
    expect(slot.getSnapshot().status).toBe('stopped');
    expect(actor.getSnapshot().timers).toHaveLength(0);
    clock.increment(100);
    expect(fired).not.toHaveBeenCalled();
    actor.stop();
  }
);

it('keeps the original deadline if hot swap would restart a timed invocation', () => {
  const clock = new SimulatedClock();
  const fired = vi.fn();
  const actor = startSecond(clock, fired);
  clock.increment(40);
  const before = actor.getSnapshot();
  expect(_hotSwapActorLogic(actor, parallelParent('same', true, fired))).toBe(
    false
  );
  expect(actor.getSnapshot()).toBe(before);
  // Exit the first region so only the second listens for the timeout.
  actor.send({ type: 'leave' });
  clock.increment(59);
  expect(fired).not.toHaveBeenCalled();
  clock.increment(1);
  expect(fired).toHaveBeenCalledExactlyOnceWith('second');
  actor.stop();
});
