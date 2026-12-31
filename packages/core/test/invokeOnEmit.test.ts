import { createActor, createCallbackLogic, createMachine } from '../src';
import { restoreActor } from '../src/persist/index.ts';

describe('invoke.onEmit', () => {
  it('reconnects before child startup without replaying parent entry', () => {
    const entered = vi.fn();
    const ticker = createCallbackLogic<
      { type: 'next' },
      undefined,
      { type: 'tick'; count: number } | { type: 'ignored' }
    >(({ emit, receive }) => {
      emit({ type: 'ignored' });
      emit({ type: 'tick', count: 1 });
      receive(() => emit({ type: 'tick', count: 2 }));
    });
    const machine = createMachine({
      actors: { ticker },
      context: { count: 0 },
      initial: 'running',
      states: {
        running: {
          entry: (_, enq) => {
            enq(() => entered());
          },
          invoke: {
            id: 'ticker',
            src: 'ticker',
            onEmit: {
              tick: ({ context, event }) => {
                expectTypeOf(event).toEqualTypeOf<{
                  type: 'tick';
                  count: number;
                }>();
                return { context: { count: context.count + event.count } };
              }
            }
          }
        }
      }
    });
    let actor = createActor(machine).start();
    expect(actor.getSnapshot().context.count).toBe(1);
    for (const expected of [2, 5]) {
      const saved = JSON.parse(JSON.stringify(actor.getPersistedSnapshot()));
      actor.stop();
      actor = restoreActor(machine, saved).start();
      expect(actor.getSnapshot().context.count).toBe(expected);
      actor.getSnapshot().children.ticker!.send({ type: 'next' });
      expect(actor.getSnapshot().context.count).toBe(expected + 2);
      expect(entered).toHaveBeenCalledTimes(1);
    }
    actor.stop();
  });

  it('isolates inline siblings and disconnects on exit', () => {
    const emitters: Array<() => void> = [];
    const child = createCallbackLogic(({ emit }) => {
      emitters.push(() => emit({ type: 'ping' }));
    });
    const machine = createMachine({
      context: { source: '' },
      initial: 'watching',
      states: {
        watching: {
          invoke: [
            {
              id: 'left',
              src: child,
              onEmit: { ping: () => ({ context: { source: 'left' } }) }
            },
            {
              id: 'right',
              src: child,
              onEmit: { ping: () => ({ context: { source: 'right' } }) }
            }
          ],
          on: { leave: { target: 'idle' } }
        },
        idle: {}
      }
    });
    const original = createActor(machine).start();
    const saved = JSON.parse(JSON.stringify(original.getPersistedSnapshot()));
    original.stop();
    const restored = restoreActor(machine, saved).start();
    emitters[3]();
    expect(restored.getSnapshot().context.source).toBe('right');
    emitters[2]();
    expect(restored.getSnapshot().context.source).toBe('left');
    restored.send({ type: 'leave' });
    emitters[3]();
    expect(restored.getSnapshot().context.source).toBe('left');
    restored.stop();
  });
});
