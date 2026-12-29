import { z } from 'zod';
import {
  createActor,
  createAsyncLogic,
  createMachine,
  createSystem,
  initialTransition,
  setup,
  type AnyActor,
  type AnyActorRef
} from '../src/index.ts';
import { restoreActor } from '../src/persist/index.ts';

const model = createMachine({
  schemas: { context: z.object({ total: z.number() }) },
  context: { total: 42 }
});
const child = createMachine({
  schemas: {
    context: z.object({ total: z.number() }),
    input: z.object({ total: z.number() })
  },
  context: ({ input }) => ({ total: input.total })
});

describe('system in invoke input', () => {
  it('is typed by the system registry', () => {
    const system = createSystem({ registry: { model } });
    const s = system.setup({ actors: { child } });
    const machine = s.createMachine({
      initial: 'idle',
      invoke: { src: model, registryKey: 'model' },
      states: {
        idle: { on: { START: { target: 'active' } } },
        active: {
          invoke: {
            id: 'child',
            src: 'child',
            input: ({ system }) => {
              // @ts-expect-error unknown registry key
              system.get('missing');
              return {
                total: system.get('model')!.getSnapshot().context.total
              };
            }
          }
        }
      }
    });
    const actor = system.createActor(machine).start();
    actor.send({ type: 'START' });

    expect(
      (actor.getSnapshot().children.child as AnyActorRef).getSnapshot().context
    ).toEqual({ total: 42 });
    actor.stop();
  });

  it('is typed in createInvoke and inline invokes', () => {
    const s = createSystem({ registry: { model } }).setup({});
    const load = createAsyncLogic({
      schemas: { input: z.object({ total: z.number() }) },
      run: async ({ input }) => input.total
    });
    s.createMachine({
      invoke: s.createInvoke({
        src: load,
        input: ({ system }) => ({
          total: system.get('model')?.getSnapshot().context.total ?? 0
        })
      })
    });
    s.createMachine({
      invoke: {
        src: load,
        input: ({ system }) => ({
          total: system.get('model')?.getSnapshot().context.total ?? 0
        })
      }
    });
  });

  it('resolves actors invoked by the same state and in pure transitions', () => {
    const seen: unknown[] = [];
    const machine = setup({}).createMachine({
      invoke: [
        { src: model, registryKey: 'model' },
        {
          src: createMachine({}),
          input: ({ system }) => {
            seen.push(system.get('model')?.getSnapshot().context);
          }
        }
      ]
    });

    createActor(machine).start().stop();
    initialTransition(machine);

    expect(seen).toEqual([{ total: 42 }, { total: 42 }]);
  });
});

describe('invoke src chosen from context', () => {
  it('invokes the selected registered actor on each entry', () => {
    const machine = setup({
      schemas: { context: z.object({ index: z.number() }) },
      actors: {
        first: createMachine({ initial: 'one', states: { one: {} } }),
        second: createMachine({ context: { step: 2 } })
      }
    }).createMachine({
      context: { index: 0 },
      initial: 'step',
      states: {
        step: {
          invoke: {
            id: 'step',
            src: ({ context }) => (context.index === 0 ? 'first' : 'second')
          },
          on: {
            NEXT: ({ context }) => ({
              target: 'step',
              reenter: true,
              context: { index: context.index + 1 }
            })
          }
        }
      }
    });
    const actor = createActor(machine).start();
    const src = () => (actor.getSnapshot().children.step as AnyActor).src;

    expect(src()).toBe('first');
    actor.send({ type: 'NEXT' });
    expect(src()).toBe('second');
    actor.stop();
  });

  it.each(['key', 'logic'] as const)(
    'restores a registered actor returned by %s',
    (kind) => {
      const machine = setup({
        schemas: { context: z.object({ index: z.number() }) },
        actors: {
          first: createMachine({ initial: 'one', states: { one: {} } }),
          second: createMachine({
            initial: 'two',
            states: { two: { on: { ADVANCE: { target: 'three' } } }, three: {} }
          })
        }
      }).createMachine({
        context: { index: 1 },
        invoke: {
          id: 'step',
          src: ({ actors, context }) => {
            const key = context.index === 0 ? 'first' : 'second';
            return kind === 'key' ? key : actors[key];
          }
        }
      });
      const actor = createActor(machine).start();
      (actor.getSnapshot().children.step as AnyActorRef).send({
        type: 'ADVANCE'
      });
      const persisted = JSON.parse(
        JSON.stringify(actor.getPersistedSnapshot())
      );
      actor.stop();

      const restored = restoreActor(machine, persisted).start();
      const step = restored.getSnapshot().children.step as AnyActorRef;

      expect(step.getSnapshot().value).toBe('three');
      restored.stop();
    }
  );
});
