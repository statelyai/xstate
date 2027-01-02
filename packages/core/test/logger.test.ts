import { createActor, createMachine } from '../src';

describe('logger', () => {
  it('system logger should be default logger for actors (invoked from machine)', () => {
    expect.assertions(1);
    const machine = createMachine({
      invoke: {
        src: createMachine({
          entry: (_, enq) => {
            enq.log('hello');
          }
        })
      }
    });

    const actor = createActor(machine, {
      logger: (arg) => {
        expect(arg).toEqual('hello');
      }
    }).start();

    actor.start();
  });

  it('system logger should be default logger for actors (spawned from machine)', () => {
    expect.assertions(1);
    const machine = createMachine({
      entry: (_, enq) =>
        void enq.spawn(
          createMachine({
            entry: (_, enq) => {
              enq.log('hello');
            }
          })
        )
    });

    const actor = createActor(machine, {
      logger: (arg) => {
        expect(arg).toEqual('hello');
      }
    }).start();

    actor.start();
  });

  it('uses the default logger when the `logger` option is undefined', () => {
    const machine = createMachine({
      invoke: {
        id: 'child',
        src: createMachine({
          entry: (_, enq) => {
            enq.log('hello');
          }
        })
      }
    });

    const actor = createActor(machine, { logger: undefined });
    actor.subscribe({ error: () => {} });
    actor.start();

    expect(actor.getSnapshot().status).toBe('active');
    expect(actor.getSnapshot().children.child!.getSnapshot().status).toBe(
      'active'
    );
  });
});
