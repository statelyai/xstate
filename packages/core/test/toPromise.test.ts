import z from 'zod';
import {
  createActor,
  createMachine as createMachine,
  createAsyncLogic,
  toPromise
} from '../src';

describe('toPromise', () => {
  it('should be awaitable', async () => {
    const promiseActor = createActor(
      createAsyncLogic({ run: () => Promise.resolve(42) })
    ).start();

    const result = await toPromise(promiseActor);

    result satisfies number;

    expect(result).toEqual(42);
  });

  it('should await actors', async () => {
    const machine = createMachine({
      schemas: {
        output: z.object({
          count: z.number()
        })
      },
      initial: 'pending',
      states: {
        pending: {
          on: {
            RESOLVE: { target: 'done' }
          }
        },
        done: {
          type: 'final'
        }
      },
      output: { count: 42 }
    });

    const actor = createActor(machine).start();

    setTimeout(() => {
      actor.send({ type: 'RESOLVE' });
    }, 1);

    const data = await toPromise(actor);

    data satisfies { count: number };

    expect(data).toEqual({ count: 42 });
  });

  it('should await already done actors', async () => {
    const machine = createMachine({
      schemas: {
        output: z.object({
          count: z.number()
        })
      },
      initial: 'done',
      states: {
        done: {
          type: 'final'
        }
      },
      output: { count: 42 }
    });

    const actor = createActor(machine).start();

    const data = await toPromise(actor);

    data satisfies { count: number };

    expect(data).toEqual({ count: 42 });
  });

  it('should handle errors', async () => {
    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          on: {
            REJECT: () => {
              throw new Error('oh noes');
            }
          }
        }
      }
    });

    const actor = createActor(machine).start();

    setTimeout(() => {
      actor.send({ type: 'REJECT' });
    });

    try {
      await toPromise(actor);
    } catch (err) {
      expect(err).toEqual(new Error('oh noes'));
    }
  });

  it('should immediately resolve for a done actor', async () => {
    const machine = createMachine({
      initial: 'done',
      states: {
        done: {
          type: 'final'
        }
      },
      output: {
        count: 100
      }
    });

    const actor = createActor(machine).start();

    expect(actor.getSnapshot().status).toBe('done');
    expect(actor.getSnapshot().output).toEqual({ count: 100 });

    const output = await toPromise(actor);

    expect(output).toEqual({ count: 100 });
  });

  it.todo('should immediately reject for an actor that had an error', async () => {
    const machine = createMachine({
      entry: (_, enq) => {
        enq(() => {
          throw new Error('oh noes');
        });
      }
    });

    const actor = createActor(machine).start();

    expect(actor.getSnapshot().status).toBe('error');
    expect(actor.getSnapshot().error).toEqual(new Error('oh noes'));

    await expect(toPromise(actor)).rejects.toEqual(new Error('oh noes'));
  });

  it('should settle for an actor that was already stopped', async () => {
    const machine = createMachine({});
    const live = createActor(machine).start();
    const settledOnStop = toPromise(live);
    live.stop();

    const stopped = createActor(machine).start();
    stopped.stop();
    const pending = Symbol('pending');

    // Same result as a call made before the actor stopped.
    await expect(settledOnStop).resolves.toBeUndefined();
    await expect(
      Promise.race([
        toPromise(stopped),
        new Promise((resolve) => setTimeout(() => resolve(pending), 100))
      ])
    ).resolves.toBeUndefined();
  });

  it('should reject with the stored error when an actor that failed to initialize is stopped before starting', async () => {
    const machine = createMachine({
      context: () => {
        throw new Error('init failed');
      }
    });
    const actor = createActor(machine);
    const before = toPromise(actor);
    actor.stop();

    expect(actor.getSnapshot().status).toBe('error');
    await expect(before).rejects.toEqual(new Error('init failed'));
    await expect(toPromise(actor)).rejects.toEqual(new Error('init failed'));
  });
});
