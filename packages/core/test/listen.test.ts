import {
  createActor,
  createStepLogic,
  createMachine,
  createCallbackLogic,
  createAsyncLogic,
  getInitialMicrosteps,
  getMicrosteps,
  initialTransition,
  transition,
  types
} from '../src';
import { restoreActor } from '../src/persist/index.ts';
import type { AnyActor } from '../src';

describe('enq.listen()', () => {
  it('listens to emitted events from a spawned actor', async () => {
    // Use custom logic that emits when it receives an event
    const childLogic = createStepLogic<
      { triggered: boolean },
      undefined,
      { type: 'TRIGGER' },
      any, // TInput
      { type: 'childEvent'; value: number }
    >({
      context: { triggered: false },
      run: ({ context, event }, enq) => {
        if (event.type === 'TRIGGER') {
          enq.emit({ type: 'childEvent', value: 42 });
          return { context: { triggered: true } };
        }
        return;
      }
    });

    const receivedEvents: any[] = [];

    const parentMachine = createMachine({
      initial: 'active',
      states: {
        active: {
          entry: (_, enq) => {
            const childRef = enq.spawn(childLogic, { id: 'child' });
            enq.listen(childRef, 'childEvent', (ev) => ({
              type: 'CHILD_EMITTED',
              payload: (ev as any).value
            }));
            // Send event to child after a short delay
            setTimeout(() => {
              childRef.send({ type: 'TRIGGER' });
            }, 10);
          },
          on: {
            CHILD_EMITTED: ({ event }, enq) => {
              enq(() => receivedEvents.push(event));
              return {
                target: 'done'
              };
            }
          }
        },
        done: {
          type: 'final'
        }
      }
    });

    const actor = createActor(parentMachine);
    actor.start();

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(receivedEvents).toHaveLength(1);
    expect(receivedEvents[0].type).toBe('CHILD_EMITTED');
    expect(receivedEvents[0].payload).toBe(42);
  });

  it('listens to emitted events from a spawned actor during startup', () => {
    const childLogic = createCallbackLogic(({ emit }) => {
      emit({ type: 'childEvent' });
    });

    const receivedEvents: any[] = [];

    const parentMachine = createMachine({
      entry: (_, enq) => {
        const childRef = enq.spawn(childLogic, { id: 'child' });
        enq.listen(childRef, 'childEvent', () => ({ type: 'CHILD_EMITTED' }));
      },
      on: {
        CHILD_EMITTED: ({ event }, enq) => {
          enq(() => receivedEvents.push(event));
        }
      }
    });

    createActor(parentMachine).start();

    expect(receivedEvents).toHaveLength(1);
    expect(receivedEvents[0].type).toBe('CHILD_EMITTED');
  });

  it('listens to emitted events from an invoked actor during startup', () => {
    const childLogic = createCallbackLogic(({ emit }) => {
      emit({ type: 'childEvent' });
    });

    const receivedEvents: any[] = [];

    const parentMachine = createMachine({
      initial: 'active',
      states: {
        active: {
          invoke: {
            id: 'child',
            src: childLogic
          },
          entry: ({ children }, enq) => {
            enq.listen(children.child!, 'childEvent', () => ({
              type: 'CHILD_EMITTED'
            }));
          },
          on: {
            CHILD_EMITTED: ({ event }, enq) => {
              enq(() => receivedEvents.push(event));
            }
          }
        }
      }
    });

    createActor(parentMachine).start();

    expect(receivedEvents).toHaveLength(1);
    expect(receivedEvents[0].type).toBe('CHILD_EMITTED');
  });

  it('listens to emitted events from an actor passed through input', () => {
    const childLogic = createCallbackLogic(({ emit }) => {
      emit({ type: 'childEvent' });
    });

    const childRef = createActor(childLogic);
    const receivedEvents: any[] = [];

    const parentMachine = createMachine({
      schemas: {
        context: types<{ childRef: AnyActor }>(),
        input: types<{ childRef: AnyActor }>()
      },
      context: ({ input }) => ({
        childRef: input.childRef
      }),
      entry: ({ context }, enq) => {
        enq.listen(context.childRef, 'childEvent', () => ({
          type: 'CHILD_EMITTED'
        }));
      },
      on: {
        CHILD_EMITTED: ({ event }, enq) => {
          enq(() => receivedEvents.push(event));
        }
      }
    });

    createActor(parentMachine, { input: { childRef } }).start();
    childRef.start();

    expect(receivedEvents).toHaveLength(1);
    expect(receivedEvents[0].type).toBe('CHILD_EMITTED');
  });

  it('supports wildcard event matching', async () => {
    const childLogic = createCallbackLogic<
      any,
      any,
      { type: string; value: number }
    >(({ emit }) => {
      setTimeout(() => {
        emit({ type: 'data.update', value: 1 });
        emit({ type: 'data.delete', value: 2 });
      }, 10);
    });

    const receivedEvents: any[] = [];

    const parentMachine = createMachine({
      initial: 'active',
      states: {
        active: {
          entry: (_, enq) => {
            const childRef = enq.spawn(childLogic, { id: 'child' });
            enq.listen(childRef, 'data.*', (ev) => ({
              type: 'DATA_EVENT',
              eventType: ev.type,
              value: (ev as any).value
            }));
          },
          on: {
            DATA_EVENT: ({ event }, enq) => {
              enq(() => receivedEvents.push(event));
            }
          }
        }
      }
    });

    const actor = createActor(parentMachine).start();

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(receivedEvents).toHaveLength(2);
    expect(receivedEvents[0].eventType).toBe('data.update');
    expect(receivedEvents[1].eventType).toBe('data.delete');
  });

  it('stops listening when listener is stopped', async () => {
    const childLogic = createCallbackLogic<
      any,
      any,
      { type: 'tick'; count: number }
    >(({ emit }) => {
      let count = 0;
      const interval = setInterval(() => {
        emit({ type: 'tick', count: ++count });
      }, 10);
      return () => clearInterval(interval);
    });

    const receivedEvents: any[] = [];
    let listenerRef: AnyActor | undefined;

    const parentMachine = createMachine({
      initial: 'listening',
      states: {
        listening: {
          entry: (_, enq) => {
            const childRef = enq.spawn(childLogic, { id: 'child' });
            listenerRef = enq.listen(childRef, 'tick', (ev) => ({
              type: 'TICK',
              count: (ev as any).count
            }));
          },
          on: {
            TICK: ({ event }, enq) => {
              enq(() => receivedEvents.push(event));
            },
            STOP_LISTENING: {
              target: 'notListening'
            }
          }
        },
        notListening: {
          entry: (_, enq) => {
            if (listenerRef) {
              enq.stop(listenerRef);
            }
          }
        }
      }
    });

    const actor = createActor(parentMachine).start();

    // Wait for some ticks
    await new Promise((resolve) => setTimeout(resolve, 35));

    const countBeforeStop = receivedEvents.length;
    expect(countBeforeStop).toBeGreaterThan(0);

    // Stop listening
    actor.send({ type: 'STOP_LISTENING' });

    // Wait more
    await new Promise((resolve) => setTimeout(resolve, 35));

    // Should not have received more events after stopping
    expect(receivedEvents.length).toBe(countBeforeStop);
  });
});

describe('enq.subscribeTo()', () => {
  it('subscribes to done events from a spawned actor', async () => {
    const childLogic = createAsyncLogic({
      run: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { result: 'success' };
      }
    });

    const receivedEvents: any[] = [];

    const parentMachine = createMachine({
      initial: 'active',
      states: {
        active: {
          entry: (_, enq) => {
            const childRef = enq.spawn(childLogic, { id: 'child' });
            enq.subscribeTo(childRef, {
              done: (output) => ({
                type: 'CHILD_DONE',
                output
              })
            });
          },
          on: {
            CHILD_DONE: ({ event }, enq) => {
              enq(() => receivedEvents.push(event));
              return {
                target: 'done'
              };
            }
          }
        },
        done: {
          type: 'final'
        }
      }
    });

    const actor = createActor(parentMachine);
    actor.start();

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(actor.getSnapshot().value).toBe('done');
    expect(receivedEvents).toHaveLength(1);
    expect(receivedEvents[0].output).toEqual({ result: 'success' });
  });

  it('subscribes to error events from a spawned actor', async () => {
    const childLogic = createAsyncLogic({
      run: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        throw new Error('child error');
      }
    });

    const receivedEvents: any[] = [];

    const parentMachine = createMachine({
      initial: 'active',
      states: {
        active: {
          entry: (_, enq) => {
            const childRef = enq.spawn(childLogic, { id: 'child' });
            enq.subscribeTo(childRef, {
              error: (err) => ({
                type: 'CHILD_ERROR',
                error: err
              })
            });
          },
          on: {
            CHILD_ERROR: ({ event }, enq) => {
              enq(() => receivedEvents.push(event));
              return {
                target: 'errored'
              };
            }
          }
        },
        errored: {
          type: 'final'
        }
      }
    });

    const actor = createActor(parentMachine);
    actor.start();

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(actor.getSnapshot().value).toBe('errored');
    expect(receivedEvents).toHaveLength(1);
    expect(receivedEvents[0].error).toBeInstanceOf(Error);
  });

  it('subscribes to snapshot changes using shorthand', async () => {
    const childLogic = createStepLogic({
      context: {
        count: 0
      },
      run: ({ context, event }) => {
        if (event.type === 'xstate.init') {
          return;
        }
        return {
          context: {
            count: context.count + 1
          }
        };
      }
    });

    const snapshotChanges: any[] = [];

    const parentMachine = createMachine({
      initial: 'active',
      states: {
        active: {
          entry: (_, enq) => {
            const childRef = enq.spawn(childLogic, { id: 'child' });
            // Shorthand: single function for snapshot mapper
            enq.subscribeTo(childRef, (snapshot) => ({
              type: 'CHILD_SNAPSHOT',
              status: snapshot.status
            }));

            enq.sendTo(childRef, { type: 'increment' });
          },
          on: {
            CHILD_SNAPSHOT: ({ event }, enq) => {
              enq(() => snapshotChanges.push(event));
            }
          }
        }
      }
    });

    createActor(parentMachine).start();

    // Should have received at least one snapshot event
    expect(snapshotChanges.length).toBeGreaterThan(0);
  });

  it('subscribes to done events from a spawned actor during startup', () => {
    const childLogic = createStepLogic({
      context: undefined,
      run: () => {
        return {
          status: 'done',
          output: { result: 'success' }
        };
      }
    });

    const receivedEvents: any[] = [];

    const parentMachine = createMachine({
      entry: (_, enq) => {
        const childRef = enq.spawn(childLogic, { id: 'child' });
        enq.subscribeTo(childRef, {
          done: (output) => ({
            type: 'CHILD_DONE',
            output
          })
        });
      },
      on: {
        CHILD_DONE: ({ event }, enq) => {
          enq(() => receivedEvents.push(event));
        }
      }
    });

    createActor(parentMachine).start();

    expect(receivedEvents).toEqual([
      {
        type: 'CHILD_DONE',
        output: { result: 'success' }
      }
    ]);
  });

  it('subscribes to the initial active snapshot from a spawned actor during startup', () => {
    const childLogic = createStepLogic({
      context: { count: 0 },
      run: ({ context, event }) => {
        if (event.type === 'xstate.init') {
          return;
        }
        return {
          context: { count: context.count + 1 }
        };
      }
    });

    const snapshotChanges: any[] = [];

    const parentMachine = createMachine({
      entry: (_, enq) => {
        const childRef = enq.spawn(childLogic, { id: 'child' });
        enq.subscribeTo(childRef, (snapshot) => ({
          type: 'CHILD_SNAPSHOT',
          status: snapshot.status,
          context: snapshot.context
        }));
      },
      on: {
        CHILD_SNAPSHOT: ({ event }, enq) => {
          enq(() => snapshotChanges.push(event));
        }
      }
    });

    createActor(parentMachine).start();

    // The subscription is started before the child actor, so it receives the
    // child's initial active snapshot emitted during startup (count still 0).
    expect(snapshotChanges).toEqual([
      {
        type: 'CHILD_SNAPSHOT',
        status: 'active',
        context: { count: 0 }
      }
    ]);
  });

  it('does not subscribe to a spawned actor stopped before subscribing', () => {
    const childLogic = createStepLogic({
      context: undefined,
      run: () => {}
    });

    const snapshotChanges: any[] = [];

    const parentMachine = createMachine({
      entry: (_, enq) => {
        const childRef = enq.spawn(childLogic, { id: 'child' });
        enq.stop(childRef);
        enq.subscribeTo(childRef, (snapshot) => ({
          type: 'CHILD_SNAPSHOT',
          status: snapshot.status
        }));
      },
      on: {
        CHILD_SNAPSHOT: ({ event }, enq) => {
          enq(() => snapshotChanges.push(event));
        }
      }
    });

    createActor(parentMachine).start();

    expect(snapshotChanges).toEqual([]);
  });

  it('stops subscribing when subscription is stopped', async () => {
    const childLogic = createAsyncLogic({
      run: async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return { result: 'success' };
      }
    });

    let receivedDone = false;
    let subscriptionRef: AnyActor | undefined;

    const parentMachine = createMachine({
      initial: 'active',
      states: {
        active: {
          entry: (_, enq) => {
            const childRef = enq.spawn(childLogic, { id: 'child' });
            subscriptionRef = enq.subscribeTo(childRef, {
              done: () => ({ type: 'CHILD_DONE' })
            });
          },
          on: {
            CHILD_DONE: (_, enq) => {
              enq(() => (receivedDone = true));
              return {
                target: 'unsubscribed'
              };
            },
            UNSUBSCRIBE: {
              target: 'unsubscribed'
            }
          }
        },
        unsubscribed: {
          entry: (_, enq) => {
            if (subscriptionRef) {
              enq.stop(subscriptionRef);
            }
          }
        }
      }
    });

    const actor = createActor(parentMachine).start();

    // Unsubscribe before child completes
    await new Promise((resolve) => setTimeout(resolve, 20));
    actor.send({ type: 'UNSUBSCRIBE' });

    // Wait for child to complete
    await new Promise((resolve) => setTimeout(resolve, 150));

    // Should not have received done event
    expect(receivedDone).toBe(false);
  });

  it('subscribes to done events from an actor spawned in a transition', async () => {
    const childLogic = createAsyncLogic({
      run: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { result: 'success' };
      }
    });

    const receivedEvents: any[] = [];

    const parentMachine = createMachine({
      initial: 'idle',
      states: {
        idle: {
          on: {
            SPAWN: (_, enq) => {
              const childRef = enq.spawn(childLogic, { id: 'child' });
              enq.subscribeTo(childRef, {
                done: (output) => ({
                  type: 'CHILD_DONE',
                  output
                })
              });
            },
            CHILD_DONE: ({ event }, enq) => {
              enq(() => receivedEvents.push(event));
              return { target: 'done' };
            }
          }
        },
        done: {
          type: 'final'
        }
      }
    });

    const actor = createActor(parentMachine);
    actor.start();
    actor.send({ type: 'SPAWN' });

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(actor.getSnapshot().value).toBe('done');
    expect(receivedEvents).toHaveLength(1);
    expect(receivedEvents[0].output).toEqual({ result: 'success' });
  });

  it('subscribes to an existing child when the transition has no other effects', async () => {
    const childLogic = createAsyncLogic({
      run: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { result: 'success' };
      }
    });

    const receivedEvents: any[] = [];

    const parentMachine = createMachine({
      entry: (_, enq) => {
        enq.spawn(childLogic, { id: 'child' });
      },
      initial: 'idle',
      states: {
        idle: {
          on: {
            SUBSCRIBE: ({ children }, enq) => {
              enq.subscribeTo(children.child as AnyActor, {
                done: (output) => ({
                  type: 'CHILD_DONE',
                  output
                })
              });
            },
            CHILD_DONE: ({ event }, enq) => {
              enq(() => receivedEvents.push(event));
              return { target: 'done' };
            }
          }
        },
        done: {
          type: 'final'
        }
      }
    });

    const actor = createActor(parentMachine);
    actor.start();
    actor.send({ type: 'SUBSCRIBE' });

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(actor.getSnapshot().value).toBe('done');
    expect(receivedEvents).toHaveLength(1);
    expect(receivedEvents[0].output).toEqual({ result: 'success' });
  });

  it('listens to emitted events from an actor spawned in a transition', async () => {
    const childLogic = createCallbackLogic(({ emit }) => {
      emit({ type: 'childEvent', value: 42 } as any);
    });

    const receivedEvents: any[] = [];

    const parentMachine = createMachine({
      initial: 'idle',
      states: {
        idle: {
          on: {
            SPAWN: (_, enq) => {
              const childRef = enq.spawn(childLogic, { id: 'child' });
              enq.listen(
                childRef,
                'childEvent',
                (emitted) =>
                  ({
                    type: 'FROM_CHILD',
                    value: (emitted as any).value
                  }) as any
              );
            },
            FROM_CHILD: ({ event }, enq) => {
              enq(() => receivedEvents.push(event));
            }
          }
        }
      }
    });

    const actor = createActor(parentMachine);
    actor.start();
    actor.send({ type: 'SPAWN' });

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(receivedEvents).toHaveLength(1);
    expect(receivedEvents[0].value).toBe(42);
  });

  it('throws on getPersistedSnapshot() while an enq.subscribeTo() helper is active and succeeds after enq.stop()', async () => {
    const upload = createAsyncLogic({
      run: () => new Promise<string>(() => {})
    });

    const machine = createMachine({
      actors: { upload },
      context: { subscription: undefined as AnyActor | undefined },
      initial: 'uploading',
      states: {
        uploading: {
          entry: (_, enq) => {
            const ref = enq.spawn(upload, { id: 'upload' });
            const subscription = enq.subscribeTo(ref, {
              done: () => ({ type: 'UPLOADED' })
            });
            return { context: { subscription } };
          },
          on: {
            DETACH: ({ context }, enq) => {
              if (context.subscription) {
                enq.stop(context.subscription);
              }
              return { target: 'detached' };
            },
            UPLOADED: { target: 'uploaded' }
          }
        },
        detached: {},
        uploaded: {}
      }
    });

    const actor = createActor(machine).start();
    expect(() => actor.getPersistedSnapshot()).toThrow(/enq\.subscribeTo\(\)/);

    actor.send({ type: 'DETACH' });
    const persisted = JSON.parse(JSON.stringify(actor.getPersistedSnapshot()));
    actor.stop();

    const restored = restoreActor(machine, persisted).start();
    expect(restored.getSnapshot().value).toBe('detached');
    restored.stop();
  });

  it('throws on getPersistedSnapshot() while an enq.listen() helper is active and succeeds after enq.stop()', () => {
    const ticker = createCallbackLogic(() => {});

    const machine = createMachine({
      actors: { ticker },
      context: { listener: undefined as AnyActor | undefined },
      initial: 'listening',
      states: {
        listening: {
          entry: (_, enq) => {
            const ref = enq.spawn(ticker, { id: 'ticker' });
            const listener = enq.listen(ref, 'tick', () => ({ type: 'TICK' }));
            return { context: { listener } };
          },
          on: {
            DETACH: ({ context }, enq) => {
              if (context.listener) {
                enq.stop(context.listener);
              }
              return { target: 'detached' };
            },
            TICK: {}
          }
        },
        detached: {}
      }
    });

    const actor = createActor(machine).start();
    expect(() => actor.getPersistedSnapshot()).toThrow(/enq\.listen\(\)/);

    actor.send({ type: 'DETACH' });
    const persisted = JSON.parse(JSON.stringify(actor.getPersistedSnapshot()));
    actor.stop();

    const restored = restoreActor(machine, persisted).start();
    expect(restored.getSnapshot().value).toBe('detached');
    restored.stop();
  });

  it('throws on getPersistedSnapshot() before start() if initial entry attached enq.subscribeTo()', () => {
    const child = createAsyncLogic({
      run: () => new Promise<string>(() => {})
    });

    const machine = createMachine({
      actors: { child },
      entry: (_, enq) => {
        const ref = enq.spawn(child, { id: 'child' });
        enq.subscribeTo(ref, { done: () => ({ type: 'DONE' }) });
      }
    });

    const actor = createActor(machine);
    expect(() => actor.getPersistedSnapshot()).toThrow(/enq\.subscribeTo\(\)/);
    actor.stop();
  });

  it('scans the registry once per system version when persisting a tree', () => {
    const child = createMachine({});
    const root = createMachine({
      actors: { child },
      entry: (_, enq) => {
        for (let i = 0; i < 64; i++) {
          enq.spawn(child, { id: 'child' + i });
        }
      },
      on: {
        ATTACH: ({ children }, enq) => {
          enq.subscribeTo(children.child0!, { done: () => ({ type: 'DONE' }) });
        },
        DONE: {}
      }
    });
    const actor = createActor(root).start();
    const registry = actor.system._peekChildren!()!;
    const scans = vi.spyOn(registry, 'values');
    try {
      expect(Object.keys(actor.getSnapshot().children)).toHaveLength(64);
      actor.getPersistedSnapshot();
      actor.getPersistedSnapshot();
      expect(scans).toHaveBeenCalledTimes(1);
      actor.send({ type: 'ATTACH' });
      scans.mockClear();
      expect(() => actor.getPersistedSnapshot()).toThrow(/enq\.subscribeTo/);
      expect(scans).toHaveBeenCalledTimes(1);
    } finally {
      scans.mockRestore();
      actor.stop();
    }
  });

  it('reports E84 for active helpers in production', async () => {
    vi.resetModules();
    vi.doMock('#is-development', () => ({ default: false }));
    try {
      const { createMachine, createActor } = await import('../src/index.ts');
      const machine = createMachine({
        entry: (_, enq) => {
          const child = enq.spawn(createMachine({}));
          enq.subscribeTo(child, { done: () => ({ type: 'DONE' }) });
        },
        on: { DONE: {} }
      });
      const actor = createActor(machine).start();
      try {
        expect(() => actor.getPersistedSnapshot()).toThrow(
          'XState error E84 ("enq.subscribeTo()")'
        );
      } finally {
        actor.stop();
      }
    } finally {
      vi.doUnmock('#is-development');
      vi.resetModules();
    }
  });

  it('only rejects the actor that owns the active attached helper, not siblings, and rejects ancestors persisting that child', () => {
    const ticker = createCallbackLogic(() => {});
    const listeningChild = createMachine({
      actors: { ticker },
      entry: (_, enq) => {
        const ref = enq.spawn(ticker, { id: 'ticker' });
        enq.listen(ref, 'tick', () => ({ type: 'TICK' }));
      }
    });
    const plainChild = createMachine({});
    const root = createMachine({
      actors: { listeningChild, plainChild },
      entry: (_, enq) => {
        enq.spawn(listeningChild, { id: 'listeningChild' });
        enq.spawn(plainChild, { id: 'plainChild' });
      }
    });

    const actor = createActor(root).start();
    const { listeningChild: noisy, plainChild: plain } =
      actor.getSnapshot().children;

    expect(() => (plain as AnyActor).getPersistedSnapshot()).not.toThrow();
    expect(() => (noisy as AnyActor).getPersistedSnapshot()).toThrow(
      /enq\.listen\(\)/
    );
    expect(() => actor.getPersistedSnapshot()).toThrow(/enq\.listen\(\)/);
    actor.stop();
  });

  it('allows getPersistedSnapshot() on done or stopped actors that had enq.listen() or enq.subscribeTo()', () => {
    const ticker = createCallbackLogic(() => {});

    const finishing = createMachine({
      actors: { ticker },
      initial: 'running',
      states: {
        running: {
          entry: (_, enq) => {
            const ref = enq.spawn(ticker, { id: 'ticker' });
            enq.listen(ref, 'tick', () => ({ type: 'TICK' }));
            enq.subscribeTo(ref, () => ({ type: 'TICK' }));
          },
          on: { FINISH: { target: 'done' }, TICK: {} }
        },
        done: { type: 'final' }
      }
    });

    const doneActor = createActor(finishing).start();
    doneActor.send({ type: 'FINISH' });
    expect(doneActor.getSnapshot().status).toBe('done');
    expect(() => doneActor.getPersistedSnapshot()).not.toThrow();

    const stoppedActor = createActor(finishing).start();
    stoppedActor.stop();
    expect(() => stoppedActor.getPersistedSnapshot()).not.toThrow();

    const stoppedBeforeStart = createActor(finishing);
    stoppedBeforeStart.stop();
    expect(() => stoppedBeforeStart.getPersistedSnapshot()).not.toThrow();
  });

  it('throws E84 when persisting a pure initialTransition() snapshot with pending attached helpers without executing effects', () => {
    const startSpy = vi.fn();
    const ticker = createCallbackLogic(() => {
      startSpy();
    });

    const withListener = createMachine({
      actors: { ticker },
      entry: (_, enq) => {
        const ref = enq.spawn(ticker, { id: 'ticker' });
        enq.listen(ref, 'tick', () => ({ type: 'TICK' }));
      },
      on: { TICK: {} },
      initial: 'starting',
      states: { starting: { always: { target: 'ready' } }, ready: {} }
    });
    const steps = getInitialMicrosteps(withListener);
    expect(steps).toHaveLength(2);
    for (const [step] of steps) {
      expect(() => withListener.getPersistedSnapshot(step)).toThrow(
        /enq\.listen/
      );
    }
    const [listenSnap, listenEffects] = initialTransition(withListener);
    expect(() => withListener.getPersistedSnapshot(listenSnap)).toThrow(
      /enq\.listen\(\)/
    );
    expect(startSpy).not.toHaveBeenCalled();
    expect(listenEffects.length).toBeGreaterThan(0);

    const withSubscription = createMachine({
      actors: { ticker },
      entry: (_, enq) => {
        const ref = enq.spawn(ticker, { id: 'ticker' });
        enq.subscribeTo(ref, () => ({ type: 'TICK' }));
      },
      on: { TICK: {} }
    });
    const [subSnap] = initialTransition(withSubscription);
    expect(() => withSubscription.getPersistedSnapshot(subSnap)).toThrow(
      /enq\.subscribeTo\(\)/
    );
    expect(startSpy).not.toHaveBeenCalled();

    const [nextSnap] = transition(withSubscription, subSnap, { type: 'TICK' });
    expect(nextSnap).not.toBe(subSnap);
    expect(() => withSubscription.getPersistedSnapshot(nextSnap)).not.toThrow();

    const withStoppedListener = createMachine({
      actors: { ticker },
      entry: (_, enq) => {
        const ref = enq.spawn(ticker, { id: 'ticker' });
        const helper = enq.listen(ref, 'tick', () => ({ type: 'TICK' }));
        enq.stop(helper);
      },
      on: { TICK: {} }
    });
    const [stoppedSnap] = initialTransition(withStoppedListener);
    expect(() =>
      withStoppedListener.getPersistedSnapshot(stoppedSnap)
    ).not.toThrow();
    expect(startSpy).not.toHaveBeenCalled();
  });

  it('throws E84 when persisting a pure transition() snapshot with newly pending attached helpers without executing effects', () => {
    const startSpy = vi.fn();
    const ticker = createCallbackLogic(() => {
      startSpy();
    });

    const machine = createMachine({
      actors: { ticker },
      initial: 'idle',
      states: {
        idle: {
          on: {
            LISTEN: { target: 'listening' },
            SUBSCRIBE: { target: 'subscribing' },
            LISTEN_AND_STOP: { target: 'stoppedListener' }
          }
        },
        listening: {
          entry: (_, enq) => {
            const ref = enq.spawn(ticker, { id: 'ticker' });
            enq.listen(ref, 'tick', () => ({ type: 'TICK' }));
          },
          on: { TICK: {}, LEAVE: { target: 'idle' } }
        },
        subscribing: {
          entry: (_, enq) => {
            const ref = enq.spawn(ticker, { id: 'ticker' });
            enq.subscribeTo(ref, () => ({ type: 'TICK' }));
          },
          on: { TICK: {} }
        },
        stoppedListener: {
          entry: (_, enq) => {
            const ref = enq.spawn(ticker, { id: 'ticker' });
            const helper = enq.listen(ref, 'tick', () => ({ type: 'TICK' }));
            enq.stop(helper);
          }
        }
      }
    });

    const [idleSnap] = initialTransition(machine);
    expect(() => machine.getPersistedSnapshot(idleSnap)).not.toThrow();

    const [[listening]] = getMicrosteps(machine, idleSnap, { type: 'LISTEN' });
    expect(() => machine.getPersistedSnapshot(listening)).toThrow(
      /enq\.listen/
    );
    const [[stopped]] = getMicrosteps(machine, idleSnap, {
      type: 'LISTEN_AND_STOP'
    });
    expect(() => machine.getPersistedSnapshot(stopped)).not.toThrow();
    const [listenSnap, listenEffects] = transition(machine, idleSnap, {
      type: 'LISTEN'
    });
    expect(() => machine.getPersistedSnapshot(listenSnap)).toThrow(
      /enq\.listen\(\)/
    );
    expect(listenEffects.length).toBeGreaterThan(0);

    const [afterListenSnap] = transition(machine, listenSnap, {
      type: 'TICK'
    });
    expect(afterListenSnap).not.toBe(listenSnap);
    expect(() => machine.getPersistedSnapshot(afterListenSnap)).not.toThrow();

    const [subSnap] = transition(machine, idleSnap, { type: 'SUBSCRIBE' });
    expect(() => machine.getPersistedSnapshot(subSnap)).toThrow(
      /enq\.subscribeTo\(\)/
    );

    const [stoppedSnap] = transition(machine, idleSnap, {
      type: 'LISTEN_AND_STOP'
    });
    expect(() => machine.getPersistedSnapshot(stoppedSnap)).not.toThrow();
    expect(startSpy).not.toHaveBeenCalled();
  });
});
