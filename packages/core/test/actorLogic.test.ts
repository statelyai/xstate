import { assertEvent } from '../src/assert.ts';
import { EMPTY, interval, of, throwError } from 'rxjs';
import { take } from 'rxjs/operators';
import {
  AnyActorRef,
  AnyEventObject,
  createMachine,
  createActor,
  AnyActorLogic,
  Snapshot,
  ActorLogic,
  ActorRefFrom,
  AnyStateMachine,
  AnyActorSystem,
  EventObject,
  initialTransition,
  transition
} from '../src/index.ts';
import {
  createCallbackLogic,
  createStepLogic,
  createObservableLogic,
  createEventObservableLogic,
  createAsyncLogic
} from '../src/actors/index.ts';
import { createInertActorScope } from '../src/inertActorScope.ts';
import { waitFor } from '../src/waitFor.ts';
import type { Mock } from 'vitest';
import z from 'zod';
import { restoreActor } from '../src/persist/index.ts';

describe('logic (createStepLogic)', () => {
  it('should set context to null when run returns a null context', () => {
    const logic = createStepLogic<string | null, undefined>({
      context: 'user',
      run: ({ event }) => {
        if (event.type === 'logout') {
          return { context: null };
        }
      }
    });
    const actor = createActor(logic).start();

    actor.send({ type: 'other' });
    expect(actor.getSnapshot().context).toBe('user');

    actor.send({ type: 'logout' });
    expect(actor.getSnapshot().context).toBe(null);
  });

  it('returns actor termination as an ordered transition effect', () => {
    const logic = createStepLogic({
      context: undefined,
      run: ({ event }) =>
        event.type === 'finish'
          ? { status: 'done' as const, output: 42 }
          : undefined
    });
    const [active] = initialTransition(logic);

    const [done, effects] = transition(logic, active, { type: 'finish' });

    expect(done).toMatchObject({ status: 'done', output: 42 });
    expect(effects).toEqual([
      expect.objectContaining({
        kind: 'builtin',
        type: '@xstate.terminate',
        status: 'done',
        output: 42
      })
    ]);
    expect(transition(logic, done, { type: 'finish' })[1]).toEqual([]);
  });

  it('returns async actor termination from the pure transition', () => {
    const logic = createAsyncLogic({ run: async () => 42 });
    const [active] = initialTransition(logic);

    const [done, effects] = transition(logic, active, {
      type: 'xstate.async.resolve',
      data: 42
    } as any);

    expect(done).toMatchObject({ status: 'done', output: 42 });
    expect(effects.at(-1)).toMatchObject({
      type: '@xstate.terminate',
      status: 'done',
      output: 42
    });
  });

  it('returns observable completion and failure as termination effects', () => {
    const logic = createObservableLogic(() => EMPTY);
    const [active] = initialTransition(logic);
    const [done, doneEffects] = transition(logic, active, {
      type: 'xstate.observable.complete'
    } as any);
    const error = new Error('failed');
    const [failed, errorEffects] = transition(logic, active, {
      type: 'xstate.observable.error',
      data: error
    } as any);

    expect(done.status).toBe('done');
    expect(doneEffects.at(-1)).toMatchObject({
      type: '@xstate.terminate',
      status: 'done'
    });
    expect(failed).toMatchObject({ status: 'error', error });
    expect(errorEffects.at(-1)).toMatchObject({
      type: '@xstate.terminate',
      status: 'error',
      error
    });
  });

  it('returns termination when createStepLogic completes during initialization', () => {
    const logic = createStepLogic({
      context: undefined,
      run: ({ event }) =>
        event.type === 'xstate.init'
          ? { status: 'done' as const, output: 42 }
          : undefined
    });

    const [done, effects] = initialTransition(logic);

    expect(done).toMatchObject({ status: 'done', output: 42 });
    expect(effects.at(-1)).toMatchObject({
      type: '@xstate.terminate',
      status: 'done',
      output: 42
    });
  });

  it('returns a snapshot and effects from transition', () => {
    const logic = createStepLogic({
      context: { count: 0 },
      run: ({ context, event }, enq) => {
        if (event.type !== 'inc') {
          return;
        }
        enq.emit({ type: 'counted' });
        return {
          context: {
            count: context.count + 1
          }
        };
      }
    });
    const scope = createInertActorScope(logic);
    const snapshot = logic.getInitialSnapshot(scope, undefined);
    const [nextSnapshot, effects] = logic.transition(
      snapshot,
      { type: 'inc' },
      scope
    );

    expect(nextSnapshot.context).toEqual({ count: 1 });
    expect(effects).toEqual([
      expect.objectContaining({
        kind: 'emit',
        type: 'counted',
        event: { type: 'counted' }
      })
    ]);
  });

  it('tracks enqueued effects in the next snapshot', () => {
    const logic = createStepLogic({
      context: {},
      run: (_, enq) => {
        enq.effect('subscription', () => {});
      }
    });
    const [nextSnapshot, effects] = initialTransition(logic);
    const [snapshotAfterSecondTransition, repeatedEffects] = transition(
      logic,
      nextSnapshot,
      { type: 'next' }
    );

    expect(effects).toHaveLength(1);
    expect(nextSnapshot.effects).toEqual({
      subscription: { status: 'active' }
    });
    expect(repeatedEffects).toEqual([]);
    expect(snapshotAfterSecondTransition.effects).toEqual(nextSnapshot.effects);
  });

  it('does not track unnamed effects in the next snapshot', () => {
    const logic = createStepLogic({
      context: {},
      run: (_, enq) => {
        enq.effect(() => {});
      }
    });
    const scope = createInertActorScope(logic);
    const snapshot = logic.getInitialSnapshot(scope, undefined);
    const [nextSnapshot, effects] = logic.transition(
      snapshot,
      { type: 'next' },
      scope
    );
    const [, repeatedEffects] = logic.transition(
      nextSnapshot,
      { type: 'next' },
      scope
    );

    expect(nextSnapshot.effects).toBeUndefined();
    expect(effects).toHaveLength(1);
    expect(repeatedEffects).toHaveLength(1);
  });

  it('executes enqueued effects once and cleans them up when stopped', () => {
    let starts = 0;
    let stops = 0;
    const logic = createStepLogic({
      context: { count: 0 },
      run: ({ context, event }, enq) => {
        enq.effect('subscription', () => {
          starts++;
          return () => {
            stops++;
          };
        });

        if (event.type === 'inc') {
          return {
            context: { count: context.count + 1 }
          };
        }
      }
    });
    const actor = createActor(logic).start();

    actor.send({ type: 'inc' });
    actor.send({ type: 'inc' });
    actor.stop();

    expect(actor.getSnapshot().context).toEqual({ count: 2 });
    expect(starts).toBe(1);
    expect(stops).toBe(1);
  });
});

describe('hand-written actor logic', () => {
  it('completes when a transition returns a terminal snapshot without a terminate effect', () => {
    const logic: ActorLogic<
      Snapshot<number>,
      { type: 'finish' },
      unknown,
      AnyActorSystem,
      EventObject
    > = {
      initialTransition: () => [
        { status: 'active', output: undefined, error: undefined },
        []
      ],
      transition: (snapshot, event) =>
        event.type === 'finish'
          ? [{ status: 'done', output: 42, error: undefined }, []]
          : [snapshot, []],
      getInitialSnapshot: () => ({
        status: 'active',
        output: undefined,
        error: undefined
      }),
      getPersistedSnapshot: (snapshot) => snapshot
    };
    const observed: string[] = [];
    const actor = createActor(logic);
    actor.subscribe({
      next: (snapshot) => observed.push(`next:${snapshot.status}`),
      complete: () => observed.push('complete')
    });
    actor.start();

    actor.send({ type: 'finish' });

    expect(observed).toEqual(['next:active', 'next:done', 'complete']);
  });
});

describe('logic helpers', () => {
  it('creates callback logic', () => {
    const received: string[] = [];
    const actor = createActor(
      createCallbackLogic(({ receive }) => {
        receive((event) => {
          received.push(event.type);
        });
      })
    ).start();

    actor.send({ type: 'ping' });
    actor.stop();

    expect(received).toEqual(['ping']);
  });

  it('creates observable logic', async () => {
    const actor = createActor(createObservableLogic(() => of(1, 2))).start();
    const snapshot = await waitFor(actor, (s) => s.status === 'done');

    expect(snapshot.context).toBe(2);
  });
});

describe('promise logic (createAsyncLogic)', () => {
  it('should interpret a promise', async () => {
    const promiseLogic = createAsyncLogic({
      run: () =>
        new Promise<string>((res) => {
          setTimeout(() => res('hello'), 10);
        })
    });
    const actor = createActor(promiseLogic);
    actor.start();
    const snapshot = await waitFor(actor, (s) => s.output === 'hello');
    expect(snapshot.output).toBe('hello');
  });
  it('should resolve', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const actor = createActor(
      createAsyncLogic({ run: () => Promise.resolve(42) })
    );
    actor.subscribe((state) => {
      if (state.output === 42) {
        resolve();
      }
    });
    actor.start();
    return promise;
  });
  it('should resolve (observer .next)', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const actor = createActor(
      createAsyncLogic({ run: () => Promise.resolve(42) })
    );
    actor.subscribe({
      next: (state) => {
        if (state.output === 42) {
          resolve();
        }
      }
    });
    actor.start();
    return promise;
  });
  it('should reject (observer .error)', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const actor = createActor(
      createAsyncLogic({ run: () => Promise.reject('Error') })
    );
    actor.subscribe({
      error: (data) => {
        expect(data).toBe('Error');
        resolve();
      }
    });
    actor.start();
    return promise;
  });
  it('should complete (observer .complete)', async () => {
    const actor = createActor(
      createAsyncLogic({ run: () => Promise.resolve(42) })
    );
    actor.start();
    const snapshot = await waitFor(actor, (s) => s.output === 42);
    expect(snapshot.output).toBe(42);
  });
  it('should report `null` as the output when resolving `null`', async () => {
    const actor = createActor(
      createAsyncLogic({ run: async () => null })
    ).start();
    const snapshot = await waitFor(actor, (s) => s.status === 'done');
    expect(snapshot.output).toBe(null);
  });
  it('should send `output: null` to the parent when resolving `null`', async () => {
    const { resolve, promise } = Promise.withResolvers<AnyEventObject>();
    const machine = createMachine({
      invoke: {
        src: createAsyncLogic({ run: async () => null }),
        onDone: ({ event }) => {
          resolve(event);
        }
      }
    });
    createActor(machine).start();
    const event = await promise;
    expect('output' in event).toBe(true);
    expect(event.output).toBe(null);
  });
  it('should report `null` as the error when rejecting with `null`', async () => {
    const actor = createActor(
      createAsyncLogic({ run: () => Promise.reject(null) })
    );
    const { resolve, promise } = Promise.withResolvers<unknown>();
    actor.subscribe({ error: resolve });
    actor.start();
    expect(await promise).toBe(null);
    expect(actor.getSnapshot().error).toBe(null);
  });
  it('should send `error: null` to the parent when rejecting with `null`', async () => {
    const { resolve, promise } = Promise.withResolvers<AnyEventObject>();
    const machine = createMachine({
      initial: 'running',
      states: {
        running: {
          invoke: {
            src: createAsyncLogic({ run: () => Promise.reject(null) }),
            onError: ({ event }) => {
              resolve(event);
              return { target: 'failed' };
            }
          }
        },
        failed: {}
      }
    });
    createActor(machine).start();
    const event = await promise;
    expect('error' in event).toBe(true);
    expect(event.error).toBe(null);
  });
  it('should not execute when reading initial state', async () => {
    let called = false;
    const logic = createAsyncLogic({
      run: () => {
        called = true;
        return Promise.resolve(42);
      }
    });
    const actor = createActor(logic);
    actor.getSnapshot();
    expect(called).toBe(false);
  });
  it('should await steps and persist their results as effects', async () => {
    let stepExecutions = 0;
    const logic = createAsyncLogic({
      run: async (_, enq) => {
        const user = await enq.step('fetchUser', async () => {
          stepExecutions++;
          return { id: 1 };
        });

        return user.id;
      }
    });
    const actor = createActor(logic).start();
    const snapshot = await waitFor(actor, (s) => s.status === 'done');

    expect(snapshot.output).toBe(1);
    expect(snapshot.effects).toEqual({
      async: { status: 'done', output: 1 },
      fetchUser: { status: 'done', output: { id: 1 } }
    });
    expect(stepExecutions).toBe(1);

    const restoredActor = restoreActor(
      logic,
      actor.getPersistedSnapshot()
    ).start();

    expect(restoredActor.getSnapshot().output).toBe(1);
    expect(stepExecutions).toBe(1);
  });
  it('should replay active async logic while skipping completed steps', async () => {
    let runExecutions = 0;
    let firstStepExecutions = 0;
    let secondStepExecutions = 0;
    const logic = createAsyncLogic({
      run: async (_, enq) => {
        runExecutions++;
        const first = await enq.step('first', async () => {
          firstStepExecutions++;
          return 1;
        });
        const second = await enq.step('second', async () => {
          secondStepExecutions++;
          return secondStepExecutions === 1 ? new Promise<number>(() => {}) : 2;
        });

        return first + second;
      }
    });
    const actor = createActor(logic).start();

    const activeSnapshot = await waitFor(actor, (snapshot) => {
      return (
        snapshot.effects?.first?.status === 'done' &&
        snapshot.effects?.second?.status === 'active'
      );
    });

    expect(activeSnapshot.effects).toEqual({
      async: { status: 'active' },
      first: { status: 'done', output: 1 },
      second: { status: 'active' }
    });
    expect(runExecutions).toBe(1);
    expect(firstStepExecutions).toBe(1);
    expect(secondStepExecutions).toBe(1);

    const persistedSnapshot = JSON.parse(
      JSON.stringify(actor.getPersistedSnapshot())
    );
    actor.stop();

    const restoredActor = restoreActor(logic, persistedSnapshot).start();

    await waitFor(restoredActor, () => runExecutions === 2);

    const doneSnapshot = await waitFor(
      restoredActor,
      (snapshot) => snapshot.status === 'done'
    );

    expect(doneSnapshot.output).toBe(3);
    expect(doneSnapshot.effects).toEqual({
      async: { status: 'done', output: 3 },
      first: { status: 'done', output: 1 },
      second: { status: 'done', output: 2 }
    });
    expect(runExecutions).toBe(2);
    expect(firstStepExecutions).toBe(1);
    expect(secondStepExecutions).toBe(2);
  });
  it('should rerun an unresolved promise from an active persisted snapshot', async () => {
    let createdPromises = 0;
    const promiseLogic = createAsyncLogic({
      run: () => {
        createdPromises++;
        return new Promise<number>((res) => {
          setTimeout(() => res(42), 10);
        });
      }
    });
    const actor = createActor(promiseLogic);
    actor.start();
    const activePersistedState = actor.getPersistedSnapshot();
    expect(createdPromises).toBe(1);
    actor.stop();
    const restoredActor = restoreActor(promiseLogic, activePersistedState);
    restoredActor.start();
    expect(createdPromises).toBe(2);

    const snapshot = await waitFor(
      restoredActor,
      (snapshot) => snapshot.status === 'done'
    );

    expect(snapshot.output).toBe(42);
    expect(snapshot.effects).toEqual({
      async: { status: 'done', output: 42 }
    });
  });
  it('should persist a resolved promise', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const promiseLogic = createAsyncLogic({
      run: () =>
        new Promise<number>((res) => {
          res(42);
        })
    });
    const actor = createActor(promiseLogic);
    actor.start();
    setTimeout(() => {
      const resolvedPersistedState = actor.getPersistedSnapshot();
      expect(resolvedPersistedState).toMatchInlineSnapshot(`
        {
          "effects": {
            "async": {
              "output": 42,
              "status": "done",
            },
          },
          "error": undefined,
          "input": undefined,
          "output": 42,
          "status": "done",
        }
      `);
      const restoredActor = restoreActor(promiseLogic, resolvedPersistedState);
      restoredActor.start();
      expect(restoredActor.getSnapshot().output).toBe(42);
      resolve();
    }, 5);
    return promise;
  });
  it('should not invoke a resolved promise again', async () => {
    let createdPromises = 0;
    const promiseLogic = createAsyncLogic({
      run: () => {
        createdPromises++;
        return Promise.resolve(createdPromises);
      }
    });
    const actor = createActor(promiseLogic);
    actor.start();
    await new Promise((res) => setTimeout(res, 5));
    const resolvedPersistedState = actor.getPersistedSnapshot();
    expect(resolvedPersistedState).toMatchInlineSnapshot(`
      {
        "effects": {
          "async": {
            "output": 1,
            "status": "done",
          },
        },
        "error": undefined,
        "input": undefined,
        "output": 1,
        "status": "done",
      }
    `);
    expect(createdPromises).toBe(1);
    const restoredActor = restoreActor(promiseLogic, resolvedPersistedState);
    restoredActor.start();
    expect(restoredActor.getSnapshot().output).toBe(1);
    expect(createdPromises).toBe(1);
  });
  it('should not invoke a rejected promise again', async () => {
    let createdPromises = 0;
    const promiseLogic = createAsyncLogic({
      run: () => {
        createdPromises++;
        return Promise.reject(createdPromises);
      }
    });
    const actorRef = createActor(promiseLogic);
    actorRef.subscribe({ error: function preventUnhandledErrorListener() {} });
    actorRef.start();
    await new Promise((res) => setTimeout(res, 5));
    const rejectedPersistedState = actorRef.getPersistedSnapshot();
    expect(rejectedPersistedState).toMatchInlineSnapshot(`
      {
        "effects": {
          "async": {
            "error": 1,
            "status": "error",
          },
        },
        "error": 1,
        "input": undefined,
        "output": undefined,
        "status": "error",
      }
    `);
    expect(createdPromises).toBe(1);
    const actorRef2 = restoreActor(promiseLogic, rejectedPersistedState);
    actorRef2.subscribe({ error: function preventUnhandledErrorListener() {} });
    actorRef2.start();
    expect(createdPromises).toBe(1);
  });
  it('should have access to the system', () => {
    expect.assertions(1);
    const promiseLogic = createAsyncLogic({
      run: ({ system }) => {
        expect(system).toBeDefined();
        return Promise.resolve(42);
      }
    });
    createActor(promiseLogic).start();
  });
  it('should have reference to self', () => {
    expect.assertions(1);
    const promiseLogic = createAsyncLogic({
      run: ({ self }) => {
        expect(self.send).toBeDefined();
        return Promise.resolve(42);
      }
    });
    createActor(promiseLogic).start();
  });
  it('should abort when stopping', async () => {
    const deferred = Promise.withResolvers<number>();
    const fn = vi.fn();
    const promiseLogic = createAsyncLogic({
      run: (ctx) => {
        return new Promise((res) => {
          ctx.signal.addEventListener('abort', fn);
        });
      }
    });
    const actor = createActor(promiseLogic);
    actor.start();
    actor.stop();
    deferred.resolve(42);
    await deferred.promise;
    expect(fn).toHaveBeenCalled();
  });
  it('should not abort when stopped if promise is resolved/rejected', async () => {
    const resolvedDeferred = Promise.withResolvers<number>();
    const resolvedSignalListener = vi.fn();
    const resolvedPromiseLogic = createAsyncLogic({
      run: (ctx) => {
        ctx.signal.addEventListener('abort', resolvedSignalListener);
        return resolvedDeferred.promise;
      }
    });
    const rejectedDeferred = Promise.withResolvers<number>();
    const rejectedSignalListener = vi.fn();
    const rejectedPromiseLogic = createAsyncLogic({
      run: (ctx) => {
        ctx.signal.addEventListener('abort', rejectedSignalListener);
        return rejectedDeferred.promise.catch(() => {});
      }
    });
    const actor = createActor(resolvedPromiseLogic);
    actor.start();
    resolvedDeferred.resolve(42);
    await waitFor(actor, (s) => s.status === 'done');
    actor.stop();
    expect(resolvedSignalListener).not.toHaveBeenCalled();
    const actor2 = createActor(rejectedPromiseLogic);
    actor2.start();
    rejectedDeferred.reject(50);
    await rejectedDeferred.promise.catch(() => {});
    await waitFor(actor2, (s) => s.status === 'done');
    actor2.stop();
    expect(rejectedSignalListener).not.toHaveBeenCalled();
  });
  it('should not reuse the same signal for different actors with same logic', async () => {
    let deferredMap: Map<string, PromiseWithResolvers<number>> = new Map();
    let signalListenerMap: Map<string, Mock> = new Map();
    const p = createAsyncLogic({
      run: ({ self, signal }) => {
        const deferred = Promise.withResolvers<number>();
        const signalListener = vi.fn();
        deferredMap.set(self.id, deferred);
        signalListenerMap.set(self.id, signalListener);
        signal.addEventListener('abort', signalListener);
        return deferred.promise;
      }
    });
    const machine = createMachine({
      type: 'parallel',
      states: {
        p1: {
          initial: 'running',
          states: {
            running: {
              invoke: {
                src: p,
                id: 'p1'
              },
              on: {
                CANCEL_1: { target: 'canceled' }
              }
            },
            canceled: {}
          }
        },
        p2: {
          initial: 'running',
          states: {
            running: {
              invoke: {
                src: p,
                id: 'p2',
                onDone: { target: 'done' }
              }
            },
            done: {}
          }
        }
      }
    });
    const actor = createActor(machine).start();
    const p1Deferred = deferredMap.get('p1')!;
    const p2Deferred = deferredMap.get('p2')!;
    actor.send({ type: 'CANCEL_1' });
    p1Deferred.resolve(42);
    p2Deferred.resolve(42);
    await Promise.all([
      waitFor(actor, (s) => s.matches('p1.canceled')),
      waitFor(actor, (s) => s.matches('p2.done'))
    ]);
    expect(signalListenerMap.get('p1')).toHaveBeenCalled();
    expect(signalListenerMap.get('p2')).not.toHaveBeenCalled();
  });
  it.skip('should not reuse the same signal for different actors with same logic and id', async () => {
    let deferredList: PromiseWithResolvers<number>[] = [];
    let signalListenerList: Mock[] = [];
    const p = createAsyncLogic({
      run: ({ signal }) => {
        const deferred = Promise.withResolvers<number>();
        const fn = vi.fn();
        deferredList.push(deferred);
        signalListenerList.push(fn);
        signal.addEventListener('abort', fn);
        return deferred.promise;
      }
    });
    const machine = createMachine({
      type: 'parallel',
      states: {
        p1: {
          initial: 'running',
          states: {
            running: {
              invoke: {
                src: p,
                id: 'p'
              },
              on: {
                CANCEL_1: { target: 'canceled' }
              }
            },
            canceled: {}
          }
        },
        p2: {
          initial: 'running',
          states: {
            running: {
              invoke: {
                src: p,
                id: 'p',
                onDone: { target: 'done' }
              }
            },
            done: {}
          }
        }
      }
    });
    const actor = createActor(machine).start();
    const p1Deferred = deferredList[0];
    const p2Deferred = deferredList[1];
    const p1Fn = signalListenerList[0];
    const p2Fn = signalListenerList[1];
    actor.send({ type: 'CANCEL_1' });
    p1Deferred.resolve(42);
    p2Deferred.resolve(42);
    await Promise.all([
      waitFor(actor, (s) => s.matches('p1.canceled')),
      waitFor(actor, (s) => s.matches('p2.done'))
    ]);
    expect(p1Fn).toHaveBeenCalled();
    expect(p2Fn).not.toHaveBeenCalled();
  });
  it('should not reuse the same signal for the same actor when restarted', async () => {
    let deferredList: PromiseWithResolvers<number>[] = [];
    let signalListenerList: Mock[] = [];
    const p = createAsyncLogic({
      run: ({ signal }) => {
        const deferred = Promise.withResolvers<number>();
        const fn = vi.fn();
        deferredList.push(deferred);
        signalListenerList.push(fn);
        signal.addEventListener('abort', fn);
        return deferred.promise;
      }
    });
    const machine = createMachine({
      initial: 'running',
      states: {
        running: {
          invoke: {
            src: p,
            id: 'p',
            onDone: { target: 'done' }
          },
          on: {
            cancel: { target: 'canceled' }
          }
        },
        done: {
          on: {
            restart: { target: 'running' }
          }
        },
        canceled: {
          on: {
            restart: { target: 'running' }
          }
        }
      }
    });
    const actor = createActor(machine).start();
    // resolve the first promise and no canceling
    await waitFor(actor, (s) => s.matches('running'));
    const deferred1 = deferredList[0];
    const fn1 = signalListenerList[0];
    deferred1.resolve(42);
    await waitFor(actor, (s) => s.matches('done'));
    expect(fn1).not.toHaveBeenCalled();
    actor.send({ type: 'restart' });
    // cancel while running
    await waitFor(actor, (s) => s.matches('running'));
    actor.send({ type: 'cancel' });
    await waitFor(actor, (s) => s.matches('canceled'));
    const deferred2 = deferredList[1];
    deferred2.resolve(42);
    await deferred2.promise;
    const fn2 = signalListenerList[1];
    expect(fn2).toHaveBeenCalled();
  });
});
describe('logic as reducer', () => {
  it('should interpret a reducer-like logic', () => {
    const transitionLogic = createStepLogic({
      context: { enabled: 'on' as 'off' | 'on' },
      run: ({ context, event }) => {
        if (event.type === 'toggle') {
          return {
            context: {
              enabled:
                context.enabled === 'on' ? ('off' as const) : ('on' as const)
            }
          };
        }
        return;
      }
    });
    const actor = createActor(transitionLogic);
    actor.start();
    expect(actor.getSnapshot().context.enabled).toBe('on');
    actor.send({ type: 'toggle' });
    expect(actor.getSnapshot().context.enabled).toBe('off');
  });
  it('should persist reducer-like logic', () => {
    const logic = createStepLogic({
      context: {
        enabled: 'off' as 'off' | 'on'
      },
      run: ({ event }) => {
        if (event.type === 'activate') {
          return { context: { enabled: 'on' as const } };
        }
        return;
      }
    });
    const actor = createActor(logic);
    actor.start();
    actor.send({ type: 'activate' });
    const persistedSnapshot = actor.getPersistedSnapshot();
    expect(persistedSnapshot).toEqual({
      status: 'active',
      output: undefined,
      error: undefined,
      context: {
        enabled: 'on'
      }
    });
    const restoredActor = restoreActor(logic, persistedSnapshot);
    restoredActor.start();
    expect(restoredActor.getSnapshot().context.enabled).toBe('on');
  });
  it('should have access to the system', () => {
    expect.assertions(1);
    const transitionLogic = createStepLogic({
      context: 0,
      run: ({ event, system }) => {
        if (event.type === 'xstate.init') {
          return;
        }
        expect(system).toBeDefined();
        return { context: 42 };
      }
    });
    const actor = createActor(transitionLogic);
    actor.start();
    actor.send({ type: 'a' });
  });
  it('should have reference to self', () => {
    expect.assertions(1);
    const transitionLogic = createStepLogic({
      context: 0,
      run: ({ event, self }) => {
        if (event.type === 'xstate.init') {
          return;
        }
        expect(self.send).toBeDefined();
        return { context: 42 };
      }
    });
    const actor = createActor(transitionLogic);
    actor.start();
    actor.send({ type: 'a' });
  });
});
describe('observable logic (createObservableLogic)', () => {
  it('should replace the previous value when the observable emits null', () => {
    const actor = createActor(createObservableLogic(() => of('user', null)));

    actor.start();

    expect(actor.getSnapshot().context).toBe(null);
  });

  it('should interpret an observable', async () => {
    const observableLogic = createObservableLogic(() =>
      interval(10).pipe(take(4))
    );
    const actor = createActor(observableLogic).start();
    const snapshot = await waitFor(actor, (s) => s.status === 'done');
    expect(snapshot.context).toEqual(3);
  });
  it('should resolve', () => {
    const actor = createActor(createObservableLogic(() => of(42)));
    const spy = vi.fn();
    actor.subscribe((snapshot) => spy(snapshot.context));
    actor.start();
    expect(spy).toHaveBeenCalledWith(42);
  });
  it('should resolve (observer .next)', () => {
    const actor = createActor(createObservableLogic(() => of(42)));
    const spy = vi.fn();
    actor.subscribe({
      next: (snapshot) => spy(snapshot.context)
    });
    actor.start();
    expect(spy).toHaveBeenCalledWith(42);
  });
  it('should reject (observer .error)', () => {
    const actor = createActor(
      createObservableLogic(() => throwError(() => 'Observable error.'))
    );
    const spy = vi.fn();
    actor.subscribe({
      error: spy
    });
    actor.start();
    expect(spy.mock.calls).toMatchInlineSnapshot(`
      [
        [
          "Observable error.",
        ],
      ]
    `);
  });
  it('should complete (observer .complete)', () => {
    const actor = createActor(createObservableLogic(() => EMPTY));
    const spy = vi.fn();
    actor.subscribe({
      complete: spy
    });
    actor.start();
    expect(spy).toHaveBeenCalled();
  });
  it('should not execute when reading initial state', () => {
    let called = false;
    const logic = createObservableLogic(() => {
      called = true;
      return EMPTY;
    });
    const actor = createActor(logic);
    actor.getSnapshot();
    expect(called).toBe(false);
  });
  it('should have access to the system', () => {
    expect.assertions(1);
    const observableLogic = createObservableLogic(({ system }) => {
      expect(system).toBeDefined();
      return of(42);
    });
    createActor(observableLogic).start();
  });
  it('should have reference to self', () => {
    expect.assertions(1);
    const observableLogic = createObservableLogic(({ self }) => {
      expect(self.send).toBeDefined();
      return of(42);
    });
    createActor(observableLogic).start();
  });
});
describe('eventObservable logic (createEventObservableLogic)', () => {
  it('should have access to the system', () => {
    expect.assertions(1);
    const observableLogic = createEventObservableLogic(({ system }) => {
      expect(system).toBeDefined();
      return of({ type: 'a' });
    });
    createActor(observableLogic).start();
  });
  it('should have reference to self', () => {
    expect.assertions(1);
    const observableLogic = createEventObservableLogic(({ self }) => {
      expect(self.send).toBeDefined();
      return of({ type: 'a' });
    });
    createActor(observableLogic).start();
  });
});
describe('callback logic (createCallbackLogic)', () => {
  it('should interpret a callback', () => {
    expect.assertions(1);
    const callbackLogic = createCallbackLogic(({ receive }) => {
      receive((event) => {
        expect(event).toEqual({ type: 'a' });
      });
    });
    const actor = createActor(callbackLogic).start();
    actor.send({ type: 'a' });
  });
  it('should have access to the system', () => {
    expect.assertions(1);
    const callbackLogic = createCallbackLogic(({ system }) => {
      expect(system).toBeDefined();
    });
    createActor(callbackLogic).start();
  });
  it('should have reference to self', () => {
    expect.assertions(1);
    const callbackLogic = createCallbackLogic(({ self }) => {
      expect(self.send).toBeDefined();
    });
    createActor(callbackLogic).start();
  });
  it('can send self reference in an event to parent', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const machine = createMachine({
      // types: {} as {
      //   events: { type: 'PING'; ref: AnyActorRef };
      // },
      schemas: {
        events: {
          PING: z.object({ ref: z.any() })
        }
      },
      invoke: {
        src: createCallbackLogic(({ self, sendBack, receive }) => {
          receive((event) => {
            switch (event.type) {
              case 'PONG': {
                resolve();
              }
            }
          });
          sendBack({
            type: 'PING',
            ref: self
          });
        })
      },
      on: {
        // PING: {
        //   actions: sendTo(
        //     ({ event }) => event.ref,
        //     () => ({ type: 'PONG' })
        //   )
        // }
        PING: ({ event }, enq) => {
          enq.sendTo(event.ref, { type: 'PONG' });
        }
      }
    });
    createActor(machine).start();
    return promise;
  });
  // TODO: event sourcing
  it.skip('should persist the input of a callback', () => {
    const spy = vi.fn();
    const cb = createCallbackLogic(({ input }) => {
      spy(input);
    });
    const machine = createMachine({
      // types: {} as { events: { type: 'EV'; data: number } },
      schemas: {
        events: {
          EV: z.object({ data: z.number() })
        }
      },
      initial: 'a',
      states: {
        a: {
          on: {
            EV: { target: 'b' }
          }
        },
        b: {
          invoke: {
            src: cb,
            input: ({ event }) => {
              assertEvent(event, 'EV');
              return event.data;
            }
          }
        }
      }
    });
    const actor = createActor(machine);
    actor.start();
    actor.send({
      type: 'EV',
      data: 13
    });
    const snapshot = actor.getPersistedSnapshot();
    actor.stop();
    spy.mockClear();
    const restoredActor = restoreActor(machine, snapshot);
    restoredActor.start();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(13);
  });
});
describe('machine logic', () => {
  it('should persist a machine', async () => {
    const childMachine = createMachine({
      schemas: {
        context: z.object({
          count: z.number()
        })
      },
      context: {
        count: 55
      },
      initial: 'start',
      states: {
        start: {
          invoke: {
            id: 'reducer',
            src: createStepLogic({
              context: undefined,
              run: () => undefined
            })
          }
        }
      }
    });
    const machine = createMachine({
      initial: 'waiting',
      invoke: [
        {
          id: 'a',
          src: createAsyncLogic({ run: () => Promise.resolve(42) }),
          onDone: (_, enq) => enq.raise({ type: 'done' })
        },
        {
          id: 'b',
          src: childMachine
        }
      ],
      states: {
        waiting: {
          on: {
            done: { target: 'success' }
          }
        },
        success: {}
      }
    });
    const actor = createActor(machine).start();
    await waitFor(actor, (s) => s.matches('success'));
    const persistedState = actor.getPersistedSnapshot()!;
    expect((persistedState as any).children.a).toBeUndefined();
    expect((persistedState as any).children.b.snapshot).toEqual(
      expect.objectContaining({
        context: {
          count: 55
        },
        value: 'start',
        children: {
          reducer: expect.objectContaining({
            snapshot: {
              status: 'active'
            }
          })
        }
      })
    );
  });
  // TODO: event sourcing
  it.todo('should persist and restore a nested machine', () => {
    const childMachine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: {
            NEXT: { target: 'b' }
          }
        },
        b: {
          on: {
            LAST: { target: 'c' }
          }
        },
        c: {}
      }
    });
    const parentMachine = createMachine({
      initial: 'idle',
      states: {
        idle: {
          on: {
            START: { target: 'invoked' }
          }
        },
        invoked: {
          invoke: {
            id: 'child',
            src: childMachine
          },
          on: {
            // NEXT: {
            //   actions: sendTo('child', { type: 'NEXT' })
            // },
            NEXT: ({ children }, enq) => {
              enq.sendTo(children.child, { type: 'NEXT' });
            },
            // LAST: {
            //   actions: sendTo('child', { type: 'LAST' })
            // }
            LAST: ({ children }, enq) => {
              enq.sendTo(children.child, { type: 'LAST' });
            }
          }
        }
      }
    });
    const actor = createActor(parentMachine).start();
    // parent is at 'idle'
    // ...
    actor.send({ type: 'START' });
    // parent is at 'invoked'
    // child is at 'a'
    // ...
    actor.send({ type: 'NEXT' });
    // child is at 'b'
    const persistedSnapshot = actor.getPersistedSnapshot()!;
    const newActor = restoreActor(parentMachine, persistedSnapshot).start();
    const newSnapshot = newActor.getSnapshot();
    expect(newSnapshot.children.child!.getSnapshot().value).toBe('b');
    // Ensure that the child actor is started
    // LAST is sent to parent which sends LAST to child
    newActor.send({ type: 'LAST' });
    // child is at 'c'
    expect(newActor.getSnapshot().children.child!.getSnapshot().value).toBe(
      'c'
    );
  });
  it('should return the initial persisted state of a non-started actor', () => {
    const machine = createMachine({
      initial: 'idle',
      states: {
        idle: {}
      }
    });
    const actor = createActor(machine);
    expect(actor.getPersistedSnapshot()).toEqual(
      expect.objectContaining({
        value: 'idle'
      })
    );
  });
  it('the initial state of a child is available before starting the parent', () => {
    const machine = createMachine({
      invoke: {
        id: 'child',
        src: createMachine({
          initial: 'inner',
          states: { inner: {} }
        })
      }
    });
    const actor = createActor(machine);
    expect(
      (actor.getPersistedSnapshot() as any).children['child'].snapshot
    ).toEqual(
      expect.objectContaining({
        value: 'inner'
      })
    );
  });
  it('should not invoke an actor if it is missing in persisted state', () => {
    const machine = createMachine({
      schemas: {
        events: {
          NEXT: z.object({
            data: z.object({
              deep: z.object({
                prop: z.string()
              })
            })
          })
        }
      },
      initial: 'a',
      states: {
        a: {
          on: {
            NEXT: { target: 'b' }
          }
        },
        b: {
          invoke: {
            id: 'child',
            src: createMachine({
              schemas: {
                input: z.object({
                  deep: z.object({
                    prop: z.string()
                  })
                }),
                context: z.object({
                  value: z.string()
                })
              },
              context: ({ input }) => ({
                // this is only meant to showcase why we can't invoke this actor when it's missing in the persisted state
                // because we don't have access to the right input as it depends on the event that was used to enter state `b`
                value: input.deep.prop
              })
            }),
            input: ({ event }) => {
              assertEvent(event, 'NEXT');
              return event.data;
            }
          }
        }
      }
    });
    const actor = createActor(machine).start();
    actor.send({
      type: 'NEXT',
      data: {
        deep: {
          prop: 'value'
        }
      }
    });
    expect(actor.getSnapshot().children.child).not.toBe(undefined);
    expect(actor.getSnapshot().children.child!.getSnapshot().context).toEqual({
      value: 'value'
    });
    const persisted: any = actor.getPersistedSnapshot();
    delete persisted.children['child'];
    const rehydratedActor = restoreActor(machine, persisted).start();
    expect(rehydratedActor.getSnapshot().children.child).toBe(undefined);
  });
  it.skip('should persist a spawned actor with referenced src', () => {
    const reducer = createStepLogic({
      context: { count: 42 },
      run: () => undefined
    });
    const machine = createMachine({
      // types: {
      //   context: {} as {
      //     ref: AnyActorRef;
      //   },
      //   actors: {} as {
      //     src: 'reducer';
      //     logic: typeof reducer;
      //     ids: 'child';
      //   }
      // },
      schemas: {
        context: z.object({
          ref: z.custom<AnyActorRef>()
        })
      },
      actors: {
        reducer
      },
      context: ({ spawn, actors }) => ({
        ref: spawn(actors.reducer, { id: 'child' })
      })
    }).provide({
      actors: {
        reducer
      }
    });
    const actor = createActor(machine).start();
    const persistedSnapshot = actor.getPersistedSnapshot()!;
    expect((persistedSnapshot as any).children.child.snapshot.context).toEqual({
      count: 42
    });
    const newActor = restoreActor(machine, persistedSnapshot).start();
    const snapshot = newActor.getSnapshot();
    expect(snapshot.context.ref).toBe(snapshot.children.child);
    expect(snapshot.context.ref.getSnapshot().context.count).toBe(42);
  });
  it('should not persist a spawned actor with inline src', () => {
    const childMachine = createMachine({});
    const machine = createMachine({
      schemas: {
        context: z.object({
          childRef: z.custom<ActorRefFrom<typeof childMachine>>()
        })
      },
      context: ({ spawn }) => {
        return {
          childRef: spawn(childMachine)
        };
      }
    });
    const actorRef = createActor(machine).start();
    expect(() =>
      actorRef.getPersistedSnapshot()
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: An inline child actor cannot be persisted. Register the actor logic in createMachine({ actors: { child: childLogic } }) and spawn it with spawn(actors.child) or enq.spawn('child').]`
    );
  });
  it('should have access to the system', async () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const machine = createMachine({
      entry: ({ system }) => {
        expect(system).toBeDefined();
        resolve();
      }
    });
    createActor(machine).start();
    await promise;
  });
});
describe('composable actor logic', () => {
  it('should work with machines', () => {
    const logs: string[] = [];
    function withLogs<T extends AnyActorLogic>(actorLogic: T): T {
      return {
        ...actorLogic,
        transition: (state, event, actorScope) => {
          logs.push(event.type);
          return actorLogic.transition(state, event, actorScope);
        }
      };
    }
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: { to_b: { target: 'b' } }
        },
        b: {
          on: { to_c: { target: 'c' } }
        },
        c: {
          on: { to_a: { target: 'a' } }
        }
      }
    });
    const actor = createActor(withLogs(machine)).start();
    actor.send({ type: 'to_b' });
    actor.send({ type: 'to_c' });
    actor.send({ type: 'to_a' });
    expect(logs).toEqual(['to_b', 'to_c', 'to_a']);
  });
  it('should work with promises', async () => {
    const logs: any[] = [];
    function withLogs<T extends AnyActorLogic>(actorLogic: T): T {
      return {
        ...actorLogic,
        transition: (state: Snapshot<unknown>, event, actorScope) => {
          const result = actorLogic.transition(state, event, actorScope);
          const s = Array.isArray(result) ? result[0] : result;
          logs.push(s.output);
          return result;
        }
      };
    }
    const promiseLogic = createAsyncLogic({ run: () => Promise.resolve(42) });
    const actor = createActor(withLogs(promiseLogic)).start();
    await waitFor(actor, (s) => s.status === 'done');
    expect(logs).toEqual([42]);
  });
  it('should work with functions', () => {
    const logs: any[] = [];
    function withLogs<T extends AnyActorLogic>(actorLogic: T): T {
      return {
        ...actorLogic,
        transition: (state: Snapshot<unknown>, event, actorScope) => {
          const result = actorLogic.transition(state, event, actorScope);
          const s = Array.isArray(result) ? result[0] : result;
          logs.push(s.context);
          return result;
        }
      };
    }
    const transitionLogic = createStepLogic({
      context: 0,
      run: ({ event }: { event: { type: string; value: number } }) => ({
        context: event.value
      })
    });
    const actor = createActor(withLogs(transitionLogic)).start();
    actor.send({ type: 'a', value: 42 });
    expect(logs).toEqual([42]);
  });
  it('should work with observables', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const logs: any[] = [];
    function withLogs<T extends AnyActorLogic>(actorLogic: T): T {
      return {
        ...actorLogic,
        transition: (state: Snapshot<unknown>, event, actorScope) => {
          const result = actorLogic.transition(state, event, actorScope);
          const s = Array.isArray(result) ? result[0] : result;
          if (s.status === 'active') {
            logs.push(s.context);
          }
          return result;
        }
      };
    }
    const observableLogic = createObservableLogic(() =>
      interval(10).pipe(take(4))
    );
    const actor = createActor(withLogs(observableLogic)).start();
    actor.subscribe({
      complete: () => {
        expect(logs).toEqual([0, 1, 2, 3]);
        resolve();
      }
    });
    return promise;
  });
  it('higher-level logic wrapping a machine should be able to persist a snapshot', () => {
    const logged: any[] = [];
    function withLogging<T extends ActorLogic<any, any>>(actorLogic: T) {
      const enhancedLogic: T = {
        ...actorLogic,
        transition: (state, event, actorCtx) => {
          logged.push(event.type);
          return actorLogic.transition(state, event, actorCtx);
        }
      };
      return enhancedLogic;
    }
    const machine = createMachine({
      initial: 'start',
      states: {
        start: {
          on: { next: { target: 'working' } }
        },
        working: {
          on: { more: { target: 'done' } }
        },
        done: {}
      }
    });
    const actor = createActor(withLogging(machine)).start();
    actor.send({ type: 'next' });
    actor.send({ type: 'more' });
    expect(logged).toEqual(['next', 'more']);
    expect(actor.getSnapshot().value).toBe('done');
    expect(() => {
      actor.getPersistedSnapshot();
    }).not.toThrow();
    expect(actor.getPersistedSnapshot()).toEqual(
      expect.objectContaining({
        status: 'active',
        value: 'done'
      })
    );
  });
});
