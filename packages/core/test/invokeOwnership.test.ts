import {
  _hotSwapActorLogic,
  createActor,
  createMachine,
  type AnyActorRef
} from '../src';

const worker = createMachine({
  initial: 'running',
  states: {
    running: { on: { finish: { target: 'done' } } },
    done: { type: 'final' }
  }
});

it.each(['slot', 'other'])(
  'keeps a replacement spawned at %s on exit',
  (id) => {
    const parent = createMachine({
      actors: { worker },
      initial: 'inside',
      states: {
        inside: {
          invoke: { id: 'slot', src: 'worker' },
          on: {
            replace: ({ children }, enq) => {
              enq.stop(children.slot);
              enq.spawn('worker', { id });
            },
            leave: { target: 'outside' }
          }
        },
        outside: {}
      }
    });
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

it.each([false, true])(
  'stops only the invocation owned by the exiting parallel region (hot swap: %s)',
  (swap) => {
    const makeParent = () =>
      createMachine({
        actors: { worker },
        type: 'parallel',
        states: {
          first: {
            initial: 'running',
            states: {
              running: {
                invoke: { id: 'slot', src: 'worker' },
                on: { leave: { target: 'idle' } }
              },
              idle: {}
            }
          },
          second: {
            initial: 'idle',
            states: {
              idle: { on: { start: { target: 'running' } } },
              running: {
                invoke: { id: 'slot', src: 'worker' },
                on: { stop: { target: 'idle' } }
              }
            }
          }
        }
      });
    const actor = createActor(makeParent()).start();
    actor.getSnapshot().children.slot!.send({ type: 'finish' });
    actor.send({ type: 'start' });
    const second = actor.getSnapshot().children.slot!;
    if (swap) {
      expect(_hotSwapActorLogic(actor, makeParent())).toBe(true);
      expect(actor.getSnapshot().children.slot).toBe(second);
    }
    actor.send({ type: 'leave' });
    expect(actor.getSnapshot().children.slot).toBe(second);
    expect(second.getSnapshot().status).toBe('active');
    actor.send({ type: 'stop' });
    expect(second.getSnapshot().status).toBe('stopped');
    actor.stop();
  }
);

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
