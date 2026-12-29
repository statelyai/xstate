import { createActor, createMachine, type AnyActorRef } from '../src';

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
});

it('stops only the invocation owned by the exiting parallel region', () => {
  const parent = createMachine({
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
  const actor = createActor(parent).start();
  actor.getSnapshot().children.slot!.send({ type: 'finish' });
  actor.send({ type: 'start' });
  const second = actor.getSnapshot().children.slot!;
  actor.send({ type: 'leave' });
  expect(actor.getSnapshot().children.slot).toBe(second);
  expect(second.getSnapshot().status).toBe('active');
  actor.send({ type: 'stop' });
  expect(second.getSnapshot().status).toBe('stopped');
  actor.stop();
});
