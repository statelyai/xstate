import {
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Scope,
  Stream
} from 'effect';
import { TestClock } from 'effect/testing';
import {
  createActor,
  createCallbackLogic,
  createMachine,
  setup,
  types,
  type ActorLogic,
  type AnyActorRef,
  type EventRejection,
  type InspectionEvent,
  type Snapshot
} from 'xstate';
import {
  EffectActor,
  EffectFailure,
  createEffectActor,
  deadLetters,
  emitted,
  createEffectLogic,
  createEffectEventStreamLogic,
  createEffectStreamLogic,
  setupEffect,
  join,
  sendAndAwait,
  withActorScope
} from './index.ts';

/**
 * Polls until `predicate` holds. Effects run on detached fibers, so tests wait
 * for the condition they assert on instead of for a fixed number of ticks.
 */
const until = async (predicate: () => boolean, timeoutMs = 1000) => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
};

let scopes: Scope.Closeable[] = [];

afterEach(async () => {
  const pending = scopes;
  scopes = [];
  for (const scope of pending) {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
});

/** Runs a scoped Effect in a scope that stays open until the test ends. */
const runScoped = async <A, E>(
  effect: Effect.Effect<A, E, Scope.Scope>
): Promise<A> => {
  const scope = await Effect.runPromise(Scope.make());
  scopes.push(scope);
  return Effect.runPromise(Scope.provide(effect, scope));
};

describe('@xstate/effect runtime', () => {
  it('reports event stream sends in the source transition', async () => {
    const next = Promise.withResolvers<{ type: 'TICK' }>();
    const stream = Stream.fromEffect(Effect.promise(() => next.promise));
    const childLogic = createEffectEventStreamLogic(stream);
    const machine = setup({ actors: { childLogic } }).createMachine({
      invoke: { id: 'child', src: 'childLogic' },
      on: { TICK: {} }
    });
    const actor = await runScoped(createEffectActor(machine));
    const inspection: InspectionEvent[] = [];
    actor.inspect((event) => inspection.push(event));
    const child = actor.getSnapshot().children.child;

    next.resolve({ type: 'TICK' });
    await until(() =>
      inspection.some(
        (event) =>
          event.type === '@xstate.transition' &&
          event.actorRef === child &&
          event.event.type === 'xstate.effect.forward'
      )
    );

    const forwarded = inspection.find(
      (event) =>
        event.type === '@xstate.transition' &&
        event.actorRef === child &&
        event.event.type === 'xstate.effect.forward'
    );
    expect(forwarded?.type).toBe('@xstate.transition');
    if (forwarded?.type !== '@xstate.transition') {
      throw new Error('Expected the stream actor to forward TICK');
    }
    expect(forwarded.sent.map((sent) => sent.event.type)).toEqual(['TICK']);
  });

  it.each([20, 1000])(
    'receives %i asynchronous child events in send order',
    async (count) => {
      const child = createCallbackLogic(({ sendBack }) => {
        void (async () => {
          for (let n = 1; n <= count; n++) {
            await Promise.resolve();
            sendBack({ type: 'NUMBER', n });
          }
          sendBack({ type: 'DONE' });
        })();
      });
      const machine = setup({
        schemas: {
          context: types<{ received: number[] }>(),
          events: { NUMBER: types<{ n: number }>(), DONE: types<{}>() }
        },
        actors: { child }
      }).createMachine({
        context: { received: [] },
        invoke: { src: 'child' },
        initial: 'listening',
        states: {
          listening: {
            on: {
              NUMBER: ({ context, event }) => ({
                context: { received: [...context.received, event.n] }
              }),
              DONE: { target: 'finished' }
            }
          },
          finished: { type: 'final' }
        }
      });
      const actor = await runScoped(createEffectActor(machine));
      await until(() => actor.getSnapshot().matches('finished'));
      expect(actor.getSnapshot().context.received).toEqual(
        Array.from({ length: count }, (_, i) => i + 1)
      );
    }
  );

  it('finishes task cleanup before releasing resources in the owning actor scope', async () => {
    const order: string[] = [];
    let started = false;
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* createEffectActor(
            createEffectLogic(
              Effect.gen(function* () {
                // Acquire after yielding, once the hosted fiber has been registered.
                yield* Effect.sleep(1);
                yield* Effect.acquireRelease(Effect.void, () =>
                  Effect.sync(() => {
                    order.push('actor resource');
                  })
                ).pipe(withActorScope);
                yield* Effect.acquireRelease(Effect.void, () =>
                  Effect.sleep(5).pipe(
                    Effect.andThen(
                      Effect.sync(() => {
                        order.push('task resource');
                      })
                    )
                  )
                );
                started = true;
                return yield* Effect.never;
              })
            )
          );
          yield* Effect.promise(() => until(() => started));
        })
      )
    );
    expect(order).toEqual(['task resource', 'actor resource']);
  });

  it.each(['snapshot', 'event'] as const)(
    'releases %s stream resources when the invoking state exits',
    async (kind) => {
      let started = false;
      let released = 0;
      const stream = Stream.unwrap(
        Effect.gen(function* () {
          yield* Effect.acquireRelease(Effect.void, () =>
            Effect.sync(() => {
              released++;
            })
          );
          started = true;
          return Stream.never;
        })
      );
      const work =
        kind === 'snapshot'
          ? createEffectStreamLogic(stream)
          : createEffectEventStreamLogic(stream);
      const machine = setup({ actors: { work } }).createMachine({
        initial: 'working',
        states: {
          working: {
            invoke: { src: 'work' },
            on: { CANCEL: { target: 'idle' } }
          },
          idle: {}
        }
      });
      const actor = await runScoped(createEffectActor(machine));
      await until(() => started);
      actor.send({ type: 'CANCEL' });
      await until(() => released === 1);
      expect(actor.getSnapshot().matches('idle')).toBe(true);
      expect(actor.getSnapshot().status).toBe('active');
    }
  );

  it.each(['success', 'cancel'] as const)(
    'keeps explicitly actor-scoped resources after invocation %s',
    async (outcome) => {
      let started = false;
      let interrupted = false;
      let released = 0;
      const work = createEffectLogic(
        Effect.gen(function* () {
          yield* Effect.acquireRelease(Effect.void, () =>
            Effect.sleep(5).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  released++;
                })
              )
            )
          ).pipe(withActorScope);
          started = true;
          if (outcome === 'cancel')
            return yield* Effect.never.pipe(
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  interrupted = true;
                })
              )
            );
          return 'complete';
        })
      );
      const machine = setup({ actors: { work } }).createMachine({
        initial: 'working',
        states: {
          working: {
            invoke: { src: 'work', onDone: { target: 'idle' } },
            on: { CANCEL: { target: 'idle' } }
          },
          idle: {}
        }
      });
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const actor = yield* createEffectActor(machine);
            yield* Effect.promise(() => until(() => started));
            if (outcome === 'cancel') {
              actor.send({ type: 'CANCEL' });
              yield* Effect.promise(() => until(() => interrupted));
            }
            yield* Effect.promise(() =>
              until(() => actor.getSnapshot().matches('idle'))
            );
            expect(released).toBe(0);
            expect(actor.getSnapshot().status).toBe('active');
          })
        )
      );
      expect(released).toBe(1);
    }
  );

  it('runs an action override with a newly required service', async () => {
    class Audit extends Context.Service<
      Audit,
      { record: Effect.Effect<void> }
    >()('ProvidedAudit') {}
    let recorded = false;
    const machine = setupEffect({ actions: { audit: (_args) => Effect.void } })
      .createMachine({
        on: { GO: (args, enq) => enq(args.actions.audit, args) }
      })
      .provide({
        actions: { audit: () => Audit.use((audit) => audit.record) }
      });
    const actor = await runScoped(
      createEffectActor(machine).pipe(
        Effect.provideService(Audit, {
          record: Effect.sync(() => {
            recorded = true;
          })
        })
      )
    );
    actor.send({ type: 'GO' });
    await until(() => recorded);
    expect(actor.getSnapshot().status).toBe('active');
  });

  it.each(['success', 'failure', 'cancel'] as const)(
    'releases invocation resources on %s while the parent stays active',
    async (outcome) => {
      let started = false;
      let released = 0;
      const work = createEffectLogic(
        Effect.gen(function* () {
          yield* Effect.acquireRelease(Effect.void, () =>
            Effect.sync(() => {
              released++;
            })
          );
          started = true;
          yield* Effect.sleep(5);
          if (outcome === 'failure') return yield* Effect.fail('failed');
          if (outcome === 'cancel') return yield* Effect.never;
          return 'complete';
        })
      );
      const machine = setup({ actors: { work } }).createMachine({
        context: { releasedAtOutcome: 0 },
        initial: 'working',
        states: {
          working: {
            invoke: {
              src: 'work',
              onDone: {
                target: 'idle',
                context: () => ({ releasedAtOutcome: released })
              },
              onError: {
                target: 'idle',
                context: () => ({ releasedAtOutcome: released })
              }
            },
            on: { CANCEL: { target: 'idle' } }
          },
          idle: {}
        }
      });
      const actor = await runScoped(createEffectActor(machine));
      await until(() => started);
      if (outcome === 'cancel') actor.send({ type: 'CANCEL' });
      await until(() => actor.getSnapshot().matches('idle'));
      await until(() => released === 1);
      expect(actor.getSnapshot().status).toBe('active');
      expect(released).toBe(1);
      if (outcome !== 'cancel')
        expect(actor.getSnapshot().context.releasedAtOutcome).toBe(1);
    }
  );

  it('awaits asynchronous invocation finalizers before the enclosing scope closes', async () => {
    let started = false;
    let released = false;
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* createEffectActor(
            createEffectLogic(
              Effect.gen(function* () {
                yield* Effect.addFinalizer(() =>
                  Effect.sleep(10).pipe(
                    Effect.andThen(
                      Effect.sync(() => {
                        released = true;
                      })
                    )
                  )
                );
                started = true;
                return yield* Effect.never;
              })
            )
          );
          yield* Effect.promise(() => until(() => started));
        })
      )
    );
    expect(released).toBe(true);
  });

  it('awaits invoked task finalizers when the owning fiber is interrupted', async () => {
    const results = await Effect.runPromise(
      Effect.forEach(Array.from({ length: 10 }), () =>
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          let released = false;
          const task = Effect.acquireRelease(
            Deferred.succeed(started, undefined),
            () =>
              Effect.sync(() => {
                released = true;
              })
          ).pipe(Effect.andThen(Effect.never));
          const machine = setupEffect({
            actors: {
              task: createEffectLogic({ effect: () => Effect.scoped(task) })
            }
          }).createMachine({
            initial: 'running',
            states: { running: { invoke: { src: 'task' } } }
          });

          const owner = yield* Effect.forkChild(
            Effect.scoped(
              createEffectActor(machine).pipe(Effect.andThen(Effect.never))
            )
          );
          yield* Deferred.await(started);
          yield* Fiber.interrupt(owner);
          return released;
        })
      )
    );
    expect(results.every(Boolean)).toBe(true);
  });

  it('stops the actor and interrupts its Effect when the enclosing scope closes', async () => {
    let started = false;
    let interrupted = false;
    const logic = createEffectLogic(
      Effect.ensuring(
        Effect.sync(() => {
          started = true;
        }).pipe(Effect.andThen(Effect.never)),
        Effect.sync(() => {
          interrupted = true;
        })
      )
    );
    let actor!: EffectActor<typeof logic>;

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          actor = yield* createEffectActor(logic);
          yield* Effect.promise(() => until(() => started));

          expect(actor.getSnapshot().status).toBe('active');
          expect(interrupted).toBe(false);
        })
      )
    );

    expect(actor.getSnapshot().status).toBe('stopped');
    expect(interrupted).toBe(true);
  });

  it('releases actor-scoped finalizers when the actor is stopped', async () => {
    let started = false;
    let released = 0;
    const logic = createEffectLogic(
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            released++;
          })
        );
        started = true;
        return yield* Effect.never;
      })
    );
    const actor = await runScoped(createEffectActor(logic));
    await until(() => started);

    expect(released).toBe(0);

    actor.stop();
    await until(() => released === 1);

    expect(released).toBe(1);
  });

  it('releases actor-scoped finalizers when the enclosing scope closes', async () => {
    let started = false;
    let released = 0;

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* createEffectActor(
            createEffectLogic(
              Effect.gen(function* () {
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    released++;
                  })
                );
                started = true;
                return yield* Effect.never;
              })
            )
          );
          yield* Effect.promise(() => until(() => started));

          expect(released).toBe(0);
        })
      )
    );

    expect(released).toBe(1);
  });

  it('keeps actor-scoped finalizers open after the Effect itself completes', async () => {
    let completed = false;
    let released = 0;
    const machine = setupEffect({
      actions: {
        work: (_args) =>
          Effect.gen(function* () {
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                released++;
              })
            );
            completed = true;
          })
      }
    }).createMachine({
      on: {
        WORK: (args, enq) => enq(args.actions.work, args)
      }
    });
    const actor = await runScoped(createEffectActor(machine));

    actor.send({ type: 'WORK' });
    await until(() => completed);

    expect(released).toBe(0);
    expect(actor.getSnapshot().status).toBe('active');

    actor.stop();
    await until(() => released === 1);

    expect(released).toBe(1);
  });

  it('runs a hosted finalizer before Effect.scoped resolves', async () => {
    const order: string[] = [];
    let started = false;

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* createEffectActor(
            createEffectLogic(
              Effect.gen(function* () {
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    order.push('finalizer');
                  })
                );
                started = true;
                return yield* Effect.never;
              })
            )
          );
          yield* Effect.promise(() => until(() => started));
        })
      )
    );
    order.push('scope closed');

    expect(order).toEqual(['finalizer', 'scope closed']);
  });

  it('runs a hosted finalizer when the actor errors', async () => {
    let released = 0;
    const logic = createEffectLogic(
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            released++;
          })
        );
        return yield* Effect.fail({ code: 'BOOM' as const }).pipe(
          Effect.delay(1)
        );
      })
    );
    const actor = await runScoped(createEffectActor(logic));
    actor.subscribe({ error: () => {} });
    await until(() => actor.getSnapshot().status === 'error');
    await until(() => released === 1);

    expect(released).toBe(1);
  });

  it('tolerates stopping an actor before its scope closes', async () => {
    let started = false;
    let released = 0;

    await expect(
      Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const actor = yield* createEffectActor(
              createEffectLogic(
                Effect.gen(function* () {
                  yield* Effect.addFinalizer(() =>
                    Effect.sync(() => {
                      released++;
                    })
                  );
                  started = true;
                  return yield* Effect.never;
                })
              )
            );
            yield* Effect.promise(() => until(() => started));

            actor.stop();
            actor.stop();
            yield* Effect.promise(() => until(() => released === 1));

            expect(actor.getSnapshot().status).toBe('stopped');
          })
        )
      )
    ).resolves.toBeUndefined();

    expect(released).toBe(1);
  });

  it('drives delayed transitions with the Effect clock', async () => {
    const machine = createMachine({
      initial: 'green',
      states: {
        green: { after: { 1000: { target: 'yellow' } } },
        yellow: {}
      }
    });

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const actor = yield* createEffectActor(machine);

          expect(actor.getSnapshot().value).toBe('green');

          yield* TestClock.adjust('1 second');
          yield* Effect.promise(() =>
            until(() => actor.getSnapshot().value === 'yellow')
          );

          expect(actor.getSnapshot().value).toBe('yellow');
        })
      ).pipe(Effect.provide(TestClock.layer()))
    );
  });

  it('interrupts a pending after timer when the enclosing scope closes', async () => {
    let entered = 0;
    const machine = createMachine({
      initial: 'green',
      states: {
        green: { after: { 1000: { target: 'yellow' } } },
        yellow: {
          entry: () => {
            entered++;
          }
        }
      }
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* createEffectActor(machine);
            yield* TestClock.adjust('500 millis');
          })
        );

        // The timer fiber lived in the actor scope, which is now closed.
        yield* TestClock.adjust('5 seconds');

        expect(entered).toBe(0);
      }).pipe(Effect.provide(TestClock.layer()))
    );
  });

  it('reports self-interruption as an EffectFailure', async () => {
    const actor = await runScoped(
      createEffectActor(createEffectLogic(Effect.interrupt))
    );
    await until(() => actor.getSnapshot().status === 'error');

    const snapshot = actor.getSnapshot();
    const error: unknown = snapshot.error;
    expect(error).toBeInstanceOf(EffectFailure);
    expect(Cause.hasInterruptsOnly((error as EffectFailure<never>).cause)).toBe(
      true
    );
  });

  it('reports an Effect.timeout as a TimeoutError failure', async () => {
    const logic = createEffectLogic(
      Effect.timeout(Effect.never, Duration.millis(1))
    );
    const actor = await runScoped(createEffectActor(logic));
    actor.subscribe({ error: () => {} });
    await until(() => actor.getSnapshot().status === 'error');

    const error: unknown = actor.getSnapshot().error;
    expect(error).toBeInstanceOf(EffectFailure);
    expect(Cause.squash((error as EffectFailure<unknown>).cause)).toMatchObject(
      { _tag: 'TimeoutError' }
    );
  });

  it('reports a defect from Effect.die as the actor error', async () => {
    const defect = new Error('defect');
    const actor = await runScoped(
      createEffectActor(createEffectLogic(Effect.die(defect)))
    );
    await until(() => actor.getSnapshot().status === 'error');

    expect(actor.getSnapshot().status).toBe('error');
    expect(actor.getSnapshot().error).toBeInstanceOf(EffectFailure);
    expect(actor.getSnapshot().error?.cause.reasons).toMatchObject([
      { _tag: 'Die', defect }
    ]);
  });

  it('routes an interrupted invoked Effect to onError', async () => {
    let received: unknown;
    const worker = createEffectLogic(Effect.interrupt);
    const machine = setup({ actors: { worker } }).createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: 'worker',
            onError: ({ event }) => {
              received = event.error;
              return { target: 'failed' };
            }
          }
        },
        failed: {}
      }
    });

    const actor = await runScoped(createEffectActor(machine));
    await until(() => actor.getSnapshot().value === 'failed');

    expect(received).toBeInstanceOf(EffectFailure);
  });

  it('does not report interruption when the invoking state exits', async () => {
    let interrupted = false;
    const worker = createEffectLogic(
      Effect.ensuring(
        Effect.never,
        Effect.sync(() => {
          interrupted = true;
        })
      )
    );
    const machine = setup({ actors: { worker } }).createMachine({
      initial: 'working',
      states: {
        working: {
          invoke: { src: 'worker', id: 'worker' },
          on: { CANCEL: { target: 'cancelled' } }
        },
        cancelled: {}
      }
    });

    const actor = await runScoped(createEffectActor(machine));
    const child = actor.getSnapshot().children.worker;

    actor.send({ type: 'CANCEL' });
    await until(() => interrupted);

    expect(actor.getSnapshot().value).toBe('cancelled');
    expect(actor.getSnapshot().status).toBe('active');
    expect(child?.getSnapshot().status).toBe('stopped');
    expect(child?.getSnapshot().error).toBeUndefined();
  });

  it('interrupts a running Effect action when its actor is stopped', async () => {
    let started = false;
    let interrupted = false;
    const machine = setupEffect({
      actions: {
        work: (_args) =>
          Effect.ensuring(
            Effect.sync(() => {
              started = true;
            }).pipe(Effect.andThen(Effect.never)),
            Effect.sync(() => {
              interrupted = true;
            })
          )
      }
    }).createMachine({
      initial: 'active',
      states: {
        active: {
          on: {
            WORK: (args, enq) => enq(args.actions.work, args)
          }
        }
      }
    });
    const actor = await runScoped(createEffectActor(machine));

    actor.send({ type: 'WORK' });
    await until(() => started);
    actor.stop();
    await until(() => interrupted);

    expect(interrupted).toBe(true);
  });

  it('does not block the actor while an Effect action runs', async () => {
    let started = false;
    let finished = false;
    const machine = setupEffect({
      actions: {
        work: (_args) =>
          Effect.gen(function* () {
            started = true;
            yield* Effect.never;
            finished = true;
          })
      }
    }).createMachine({
      context: { count: 0 },
      on: {
        WORK: (args, enq) => enq(args.actions.work, args),
        PING: ({ context }) => ({ context: { count: context.count + 1 } })
      }
    });
    const actor = await runScoped(createEffectActor(machine));

    actor.send({ type: 'WORK' });
    await until(() => started);
    actor.send({ type: 'PING' });
    await until(() => actor.getSnapshot().context.count === 1);

    expect(actor.getSnapshot().context).toEqual({ count: 1 });
    expect(finished).toBe(false);
  });

  it('runs an Effect action provided through machine.provide in the host context', async () => {
    const Audit = Context.Service<{ record: (value: string) => void }>('Audit');
    const recorded: string[] = [];
    const machine = setupEffect({
      actions: {
        audit: (_args) =>
          Audit.use((audit) => Effect.sync(() => audit.record('declared')))
      }
    }).createMachine({
      on: {
        AUDIT: (args, enq) => enq(args.actions.audit, args)
      }
    });
    const provided = machine.provide({
      actions: {
        audit: (_args: unknown) =>
          Audit.use((audit) => Effect.sync(() => audit.record('provided')))
      }
    });

    const actor = await runScoped(
      Effect.provideService(createEffectActor(provided), Audit, {
        record: (value) => recorded.push(value)
      })
    );
    actor.send({ type: 'AUDIT' });
    await until(() => recorded.length > 0, 50);

    expect(recorded).toEqual(['provided']);
  });

  it('runs a plain action provided through machine.provide', async () => {
    const recorded: string[] = [];
    const machine = setupEffect({
      actions: {
        audit: (_args) => Effect.sync(() => recorded.push('declared'))
      }
    }).createMachine({
      on: {
        AUDIT: (args, enq) => enq(args.actions.audit, args)
      }
    });
    const provided = machine.provide({
      actions: {
        audit: () => {
          recorded.push('provided');
        }
      }
    });

    const actor = await runScoped(createEffectActor(provided));
    actor.send({ type: 'AUDIT' });
    await until(() => recorded.length > 0);

    expect(recorded).toEqual(['provided']);
  });

  it('observes events emitted from the createEffectLogic source args', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const logic = createEffectLogic(({ emit }) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => gate);
        emit({ type: 'progress', value: 1 });
        emit({ type: 'progress', value: 2 });
        return 'done';
      })
    );

    const collected: unknown[] = [];

    await runScoped(
      Effect.gen(function* () {
        const actor = yield* createEffectActor(logic);
        let listeners = 0;
        const actorOn = actor.on.bind(actor);
        actor.on = ((...args: Parameters<typeof actorOn>) => {
          listeners++;
          return actorOn(...args);
        }) as typeof actor.on;

        yield* Effect.forkScoped(
          Stream.runForEach(emitted(actor), (event) =>
            Effect.sync(() => {
              collected.push(event);
            })
          )
        );
        yield* Effect.promise(() => until(() => listeners > 0));
        release();
        yield* Effect.promise(() => until(() => collected.length === 2));
      })
    );

    expect(collected).toEqual([
      { type: 'progress', value: 1 },
      { type: 'progress', value: 2 }
    ]);
  });

  it('reports a failing Effect stream as an actor error', async () => {
    const failure = { code: 'STREAM_FAILED' as const };
    const actor = await runScoped(
      createEffectActor(createEffectStreamLogic(Stream.fail(failure)))
    );
    await until(() => actor.getSnapshot().status === 'error');

    expect(Cause.squash(actor.getSnapshot().error!.cause)).toEqual(failure);
  });

  it('interrupts an Effect stream when the invoking state exits', async () => {
    let interrupted = false;
    const worker = createEffectStreamLogic(
      Stream.fromEffect(
        Effect.ensuring(
          Effect.never,
          Effect.sync(() => {
            interrupted = true;
          })
        )
      )
    );
    const machine = setup({ actors: { worker } }).createMachine({
      initial: 'streaming',
      states: {
        streaming: {
          invoke: { src: 'worker' },
          on: { CANCEL: { target: 'cancelled' } }
        },
        cancelled: {}
      }
    });

    const actor = await runScoped(createEffectActor(machine));
    actor.send({ type: 'CANCEL' });
    await until(() => interrupted);

    expect(actor.getSnapshot().value).toBe('cancelled');
  });

  it('does not report interruption of an Effect that loses an internal race', async () => {
    let loserReleased = false;
    const logic = createEffectLogic(
      Effect.race(
        Effect.as(Effect.sleep('5 millis'), 'winner'),
        Effect.ensuring(
          Effect.never,
          Effect.sync(() => {
            loserReleased = true;
          })
        )
      )
    );

    const actor = await runScoped(createEffectActor(logic));
    await until(() => actor.getSnapshot().status === 'done');

    expect(actor.getSnapshot().output).toBe('winner');
    expect(actor.getSnapshot().error).toBeUndefined();
    expect(loserReleased).toBe(true);
  });

  it('resolves the Effect host through the parent chain', async () => {
    const Greeting = Context.Service<{ value: string }>('Greeting');
    const leaf = createEffectLogic(
      Greeting.use((greeting) => Effect.succeed(greeting.value))
    );
    const child = setup({ actors: { leaf } }).createMachine({
      context: { greeting: '' },
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: 'leaf',
            onDone: {
              target: 'done',
              context: ({ event }) => ({ greeting: event.output })
            }
          }
        },
        done: { type: 'final' }
      }
    });
    const root = setup({ actors: { child } }).createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: { src: 'child', id: 'child', onDone: { target: 'done' } }
        },
        done: {}
      }
    });

    const actor = await runScoped(
      Effect.provideService(createEffectActor(root), Greeting, {
        value: 'from the root'
      })
    );
    await until(() => actor.getSnapshot().value === 'done');

    expect(actor.getSnapshot().value).toBe('done');
  });

  it('runs spawned Effect logic in the host Effect context', async () => {
    const Greeting = Context.Service<{ value: string }>('Greeting');
    const leaf = createEffectLogic(
      Greeting.use((greeting) => Effect.succeed(greeting.value))
    );
    const machine = setup({ actors: { leaf } }).createMachine({
      context: { ref: undefined as AnyActorRef | undefined },
      entry: ({ actors }, enq) => ({
        context: { ref: enq.spawn(actors.leaf) }
      })
    });

    const actor = await runScoped(
      Effect.provideService(createEffectActor(machine), Greeting, {
        value: 'spawned'
      })
    );
    const ref = actor.getSnapshot().context.ref!;
    await until(() => ref.getSnapshot().status === 'done');

    expect(ref.getSnapshot().output).toBe('spawned');
  });

  it('rejects inline Effect logic passed to enq.spawn', async () => {
    const machine = setup({}).createMachine({
      context: { ref: undefined as AnyActorRef | undefined },
      entry: (_args, enq) => ({
        context: { ref: enq.spawn(createEffectLogic(Effect.succeed('inline'))) }
      })
    });

    const actor = await runScoped(createEffectActor(machine));
    const ref = actor.getSnapshot().context.ref!;
    await until(() => ref.getSnapshot().status === 'error');

    expect(String(ref.getSnapshot().error)).toMatch(
      /must be declared in setup\(\{ actors \}\)/
    );
  });

  it('rejects inline spawned logic even when another invoke has a dynamic src', async () => {
    const leaf = createEffectLogic(Effect.succeed('leaf'));
    const machine = setup({ actors: { leaf } }).createMachine({
      context: {
        declared: undefined as AnyActorRef | undefined,
        inline: undefined as AnyActorRef | undefined
      },
      initial: 'working',
      states: {
        working: {
          invoke: {
            src: ({ actors }) => actors.leaf,
            id: 'dynamic',
            onDone: { target: 'done' }
          },
          entry: ({ actors }, enq) => ({
            context: {
              declared: enq.spawn(actors.leaf),
              inline: enq.spawn(createEffectLogic(Effect.succeed('inline')))
            }
          })
        },
        done: {}
      }
    });

    const actor = await runScoped(createEffectActor(machine));
    const { declared, inline } = actor.getSnapshot().context;
    await until(() => declared!.getSnapshot().status === 'done');
    await until(() => inline!.getSnapshot().status === 'error');
    await until(() => actor.getSnapshot().value === 'done');

    // A declared actor spawned by name is allowed…
    expect(declared!.getSnapshot().output).toBe('leaf');
    // …an inline one is not, even though a dynamic `invoke.src` is nearby…
    expect(String(inline!.getSnapshot().error)).toMatch(
      /must be declared in setup\(\{ actors \}\)/
    );
    // …and the dynamically invoked child still ran.
    expect(actor.getSnapshot().value).toBe('done');
  });

  it('routes a defect in an Effect action to onError', async () => {
    const defect = new Error('boom');
    let received: unknown;
    const machine = setupEffect({
      actions: {
        boom: (_args) => Effect.die(defect)
      }
    }).createMachine({
      initial: 'active',
      states: {
        active: {
          on: { BOOM: (args, enq) => enq(args.actions.boom, args) },
          onError: ({ event }) => {
            received = event.error;
            return { target: 'failed' };
          }
        },
        failed: {}
      }
    });

    const actor = await runScoped(createEffectActor(machine));
    actor.send({ type: 'BOOM' });
    await until(() => actor.getSnapshot().value === 'failed');

    expect(received).toBeInstanceOf(EffectFailure);
    expect((received as EffectFailure<never>).cause.reasons).toMatchObject([
      { _tag: 'Die', defect }
    ]);
  });

  it('reports a send to a stopped actor as a dead letter', async () => {
    const worker = createEffectLogic(Effect.never);
    const machine = setup({ actors: { worker } }).createMachine({
      initial: 'working',
      states: {
        working: {
          invoke: { src: 'worker', id: 'worker' },
          on: { CANCEL: { target: 'cancelled' } }
        },
        cancelled: {}
      }
    });
    const letters: Array<{ reason: string; type: string }> = [];

    await runScoped(
      Effect.gen(function* () {
        const actor = yield* createEffectActor(machine);
        let subscribed = false;
        const onRejectedEvent = actor.system.onRejectedEvent;
        actor.system.onRejectedEvent = (
          listener: (rejection: EventRejection) => void
        ) => {
          subscribed = true;
          return onRejectedEvent.call(actor.system, listener);
        };
        const listening = () => subscribed;

        yield* Effect.forkScoped(
          Stream.runForEach(deadLetters(actor), (event) =>
            Effect.sync(() => {
              letters.push({
                reason: event.reason,
                type: event.event.type
              });
            })
          )
        );
        yield* Effect.promise(() => until(listening));

        const child = actor.getSnapshot().children.worker!;
        actor.send({ type: 'CANCEL' });
        yield* Effect.promise(() =>
          until(() => child.getSnapshot().status === 'stopped')
        );

        child.send({ type: 'TO_CHILD' });
        actor.stop();
        actor.send({ type: 'TO_ROOT' });

        yield* Effect.promise(() => until(() => letters.length === 2));
      })
    );

    expect(letters).toEqual([
      { reason: 'stopped', type: 'TO_CHILD' },
      { reason: 'stopped', type: 'TO_ROOT' }
    ]);
  });

  it('streams EventRejection objects and unsubscribes when the stream ends', async () => {
    const actor = createActor(createMachine({})).start();
    actor.stop();
    let active = 0;
    const onRejectedEvent = actor.system.onRejectedEvent;
    actor.system.onRejectedEvent = (
      listener: (rejection: EventRejection) => void
    ) => {
      active++;
      const subscription = onRejectedEvent.call(actor.system, listener);
      return {
        unsubscribe: () => {
          active--;
          subscription.unsubscribe();
        }
      };
    };

    const collected = Effect.runPromise(
      Stream.runCollect(Stream.take(deadLetters(actor), 1))
    );
    await until(() => active === 1);
    actor.send({ type: 'FIRST' });
    const letters: EventRejection[] = Array.from(await collected);

    expect(letters).toHaveLength(1);
    expect(letters[0]).toMatchObject({
      event: { type: 'FIRST' },
      targetRef: actor,
      reason: 'stopped'
    });
    expect(active).toBe(0);
  });

  it('accepts a createEffectLogic config without schemas', async () => {
    const logic = createEffectLogic({
      id: 'loadUser',
      effect: ({ input }: { input: { id: string } }) =>
        Effect.succeed({ greeting: `Hello ${input.id}` })
    });

    // `EffectActorLogic` does not surface the `id` that `createStepLogic` sets.
    expect(logic.id).toBe('loadUser');

    const actor = await runScoped(
      createEffectActor(logic, { input: { id: '42' } })
    );
    await until(() => actor.getSnapshot().status === 'done');

    actor.getSnapshot().output satisfies { greeting: string } | undefined;
    expect(actor.getSnapshot().output).toEqual({ greeting: 'Hello 42' });
  });

  it('runs hosted Effects inside spans named after their source', async () => {
    const spans: Array<{ name: string; attributes: Record<string, unknown> }> =
      [];
    const record = Effect.gen(function* () {
      const span = yield* Effect.currentSpan;
      spans.push({
        name: span.name,
        attributes: Object.fromEntries(span.attributes)
      });
    });
    const worker = createEffectLogic(Effect.as(record, 'ok'));
    const machine = setupEffect({
      actors: { worker },
      actions: { audit: (_args) => record }
    }).createMachine({
      initial: 'pending',
      on: { AUDIT: (args, enq) => enq(args.actions.audit, args) },
      states: {
        pending: {
          invoke: { src: 'worker', id: 'worker', onDone: { target: 'done' } }
        },
        done: {}
      }
    });

    const actor = await runScoped(createEffectActor(machine));
    await until(() => actor.getSnapshot().value === 'done');
    actor.send({ type: 'AUDIT' });
    await until(() => spans.length === 2);

    expect(spans[0]).toEqual({
      name: 'createEffectLogic',
      attributes: {
        'xstate.actor.id': 'worker',
        'xstate.actor.address': `${actor.address}/worker`
      }
    });
    expect(spans[1]).toEqual({
      name: 'action.audit',
      attributes: {
        'xstate.actor.id': actor.id,
        'xstate.actor.address': actor.address
      }
    });
  });

  it.each([
    {
      name: 'reordered { type, stateId, delay } key',
      key: { type: 'xstate.after', stateId: 'machine.waiting', delay: 1000 }
    },
    {
      name: 'partial { type, stateId } key',
      key: { type: 'xstate.after', stateId: 'machine.waiting' }
    }
  ])(
    'interrupts the Effect sleep fiber when cancelling an after timer with $name',
    async ({ key }) => {
      const state = { pending: 0 };
      const layer = Layer.effect(
        Clock.Clock,
        Effect.map(TestClock.make(), (clock) => ({
          ...clock,
          sleep: (duration: Duration.Duration) =>
            Effect.suspend(() => {
              state.pending++;
              return clock.sleep(duration);
            }).pipe(Effect.ensuring(Effect.sync(() => state.pending--)))
        }))
      );

      const machine = createMachine({
        id: 'machine',
        initial: 'waiting',
        states: {
          waiting: {
            after: { 1000: { target: 'done' } },
            on: {
              CANCEL: (_, enq) => {
                enq.cancel({ event: key });
              }
            }
          },
          done: {}
        }
      });

      await Effect.runPromise(
        Effect.gen(function* () {
          const actor = yield* createEffectActor(machine);
          yield* Effect.promise(() => until(() => state.pending === 1));
          yield* sendAndAwait(actor, { type: 'CANCEL' });
          yield* Effect.promise(() => until(() => state.pending === 0));
          expect(actor.getSnapshot().timers).toEqual([]);
          expect(state.pending).toBe(0);
        }).pipe(Effect.scoped, Effect.provide(layer))
      );
    }
  );

  it('distinguishes JSON-colliding values while matching reconstructed nested payloads in Effect timer cancellation', async () => {
    type CustomSnapshot = Snapshot<undefined> & { context: { fired: number } };
    type CustomEvent =
      | { type: 'CANCEL'; pattern: Record<string, unknown> }
      | { type: 'xstate.timer' };
    const createCustomLogic = (
      scheduled: Record<string, unknown>
    ): ActorLogic<CustomSnapshot, CustomEvent> => ({
      initialTransition: (_input, actorScope) => [
        {
          status: 'active',
          context: { fired: 0 },
          output: undefined,
          error: undefined
        },
        [
          {
            kind: 'action',
            type: 'schedule',
            action: () => {},
            params: undefined,
            args: [],
            exec: (runtime) =>
              runtime?.scheduleTimer?.(
                actorScope.self,
                { event: scheduled as any },
                1000
              )
          }
        ]
      ],
      transition: (snapshot, event, actorScope) => {
        if (event.type === 'CANCEL') {
          return [
            snapshot,
            [
              {
                kind: 'action',
                type: 'cancel',
                action: () => {},
                params: undefined,
                args: [],
                exec: (runtime) =>
                  runtime?.cancelTimer?.(actorScope.self, {
                    event: event.pattern as any
                  })
              }
            ]
          ];
        }
        if (event.type === 'xstate.timer') {
          return [
            {
              ...snapshot,
              context: { fired: snapshot.context.fired + 1 }
            },
            []
          ];
        }
        return [snapshot, []];
      },
      getInitialSnapshot: () => ({
        status: 'active',
        context: { fired: 0 },
        output: undefined,
        error: undefined
      }),
      getPersistedSnapshot: (snapshot) => snapshot
    });

    const collisionCases = [
      {
        scheduled: { type: 'PING', v: Number.NaN },
        cancel: { type: 'PING', v: null }
      },
      {
        scheduled: { type: 'PING', v: Number.POSITIVE_INFINITY },
        cancel: { type: 'PING', v: null }
      },
      {
        scheduled: { type: 'PING', meta: { v: Number.NaN } },
        cancel: { type: 'PING', meta: { v: null } }
      },
      {
        scheduled: { type: 'PING', meta: { v: Number.POSITIVE_INFINITY } },
        cancel: { type: 'PING', meta: { v: null } }
      }
    ];

    for (const { scheduled, cancel } of collisionCases) {
      const state = { pending: 0 };
      let testClock!: TestClock.TestClock;
      const layer = Layer.effect(
        Clock.Clock,
        Effect.map(TestClock.make(), (clock) => {
          testClock = clock;
          return {
            ...clock,
            sleep: (duration: Duration.Duration) =>
              Effect.suspend(() => {
                state.pending++;
                return clock.sleep(duration);
              }).pipe(Effect.ensuring(Effect.sync(() => state.pending--)))
          };
        })
      );

      await Effect.runPromise(
        Effect.gen(function* () {
          const actor = yield* createEffectActor(createCustomLogic(scheduled));
          yield* Effect.promise(() => until(() => state.pending === 1));
          yield* sendAndAwait(actor, { type: 'CANCEL', pattern: cancel });
          expect(state.pending).toBe(1);
          yield* testClock.adjust(Duration.millis(1000));
          yield* Effect.promise(() =>
            until(() => actor.getSnapshot().context.fired === 1)
          );
          expect(actor.getSnapshot().context.fired).toBe(1);
          expect(state.pending).toBe(0);
        }).pipe(Effect.scoped, Effect.provide(layer))
      );
    }

    const nestedState = { pending: 0 };
    let nestedClock!: TestClock.TestClock;
    const nestedLayer = Layer.effect(
      Clock.Clock,
      Effect.map(TestClock.make(), (clock) => {
        nestedClock = clock;
        return {
          ...clock,
          sleep: (duration: Duration.Duration) =>
            Effect.suspend(() => {
              nestedState.pending++;
              return clock.sleep(duration);
            }).pipe(Effect.ensuring(Effect.sync(() => nestedState.pending--)))
        };
      })
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const actor = yield* createEffectActor(
          createCustomLogic({ type: 'DIRECT', meta: { a: 1, b: 2 } })
        );
        yield* Effect.promise(() => until(() => nestedState.pending === 1));
        yield* sendAndAwait(actor, {
          type: 'CANCEL',
          pattern: { type: 'DIRECT', meta: { b: 2, a: 1 } }
        });
        yield* Effect.promise(() => until(() => nestedState.pending === 0));
        yield* nestedClock.adjust(Duration.millis(1000));
        expect(actor.getSnapshot().context.fired).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(nestedLayer))
    );
  });

  it('matches original invocation timeout sessionId for direct Effect cancelTimer calls', async () => {
    const worker = createCallbackLogic(() => {});
    const createTimeoutMachine = () =>
      setup({
        schemas: {
          events: {
            CANCEL_DIRECT: types<{ sessionId: string }>()
          }
        },
        actors: { worker }
      }).createMachine({
        id: 'machine',
        initial: 'working',
        states: {
          working: {
            invoke: {
              id: 'worker',
              src: 'worker',
              timeout: 1000,
              onTimeout: { target: 'timedOut' }
            },
            on: {
              CANCEL_DIRECT: ({ self, event }, enq) => {
                enq(() => {
                  const key = {
                    event: {
                      type: 'xstate.timeout.actor',
                      actorId: 'worker',
                      sessionId: event.sessionId
                    }
                  };
                  self.system.cancelTimer(self, key);
                });
              }
            }
          },
          timedOut: {}
        }
      });

    const state = { pending: 0 };
    let testClock!: TestClock.TestClock;
    const layer = Layer.effect(
      Clock.Clock,
      Effect.map(TestClock.make(), (clock) => {
        testClock = clock;
        return {
          ...clock,
          sleep: (duration: Duration.Duration) =>
            Effect.suspend(() => {
              state.pending++;
              return clock.sleep(duration);
            }).pipe(Effect.ensuring(Effect.sync(() => state.pending--)))
        };
      })
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const actorA = yield* createEffectActor(createTimeoutMachine());
        yield* Effect.promise(() => until(() => state.pending === 1));
        yield* sendAndAwait(actorA, {
          type: 'CANCEL_DIRECT',
          sessionId: 'wrong:session'
        });
        expect(state.pending).toBe(1);
        yield* testClock.adjust(Duration.millis(1000));
        yield* Effect.promise(() =>
          until(() => actorA.getSnapshot().value === 'timedOut')
        );
        expect(actorA.getSnapshot().value).toBe('timedOut');

        const actorB = yield* createEffectActor(createTimeoutMachine());
        yield* Effect.promise(() => until(() => state.pending === 1));
        const liveSessionId = actorB.getSnapshot().children.worker!.sessionId!;
        yield* sendAndAwait(actorB, {
          type: 'CANCEL_DIRECT',
          sessionId: liveSessionId
        });
        yield* Effect.promise(() => until(() => state.pending === 0));
        yield* testClock.adjust(Duration.millis(1000));
        expect(actorB.getSnapshot().value).toBe('working');
      }).pipe(Effect.scoped, Effect.provide(layer))
    );
  });
});

it.each(['task', 'stream', 'action', 'factory'] as const)(
  'retains a complete Cause through an invoked %s failure',
  async (kind) => {
    const defect = new Error('factory');
    const cause = Cause.combine(
      Cause.fail({ code: 'EXPECTED' }),
      Cause.die(defect)
    );
    const worker =
      kind === 'stream'
        ? createEffectStreamLogic(Stream.failCause(cause))
        : createEffectLogic(() => {
            if (kind === 'factory') throw defect;
            return Effect.failCause(cause);
          });
    const machine = setupEffect({
      actors: { worker },
      actions: {
        fail: (_args: { self: AnyActorRef }) => Effect.failCause(cause)
      }
    }).createMachine({
      ...(kind === 'action'
        ? { entry: (args, enq) => enq(args.actions.fail, args) }
        : { invoke: { src: 'worker' } })
    });
    const actor = await runScoped(createEffectActor(machine));
    const exit = await Effect.runPromise(Effect.exit(join(actor)));
    const error = actor.getSnapshot().error;
    expect(error).toBeInstanceOf(EffectFailure);
    expect(Exit.isFailure(exit) && exit.cause).toBe(
      (error as EffectFailure<unknown>).cause
    );
    expect(Exit.isFailure(exit) && exit.cause.reasons).toMatchObject(
      kind === 'factory'
        ? [{ _tag: 'Die', defect }]
        : [
            { _tag: 'Fail', error: { code: 'EXPECTED' } },
            { _tag: 'Die', defect }
          ]
    );
  }
);

it('preserves self-interruption of a hosted action', async () => {
  const machine = setupEffect({
    actions: { stop: (_args: { self: AnyActorRef }) => Effect.interrupt }
  }).createMachine({ entry: (args, enq) => enq(args.actions.stop, args) });
  const actor = await runScoped(createEffectActor(machine));
  const exit = await Effect.runPromise(Effect.exit(join(actor)));
  expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
    true
  );
});

it.each(['input', 'output'] as const)(
  'terminates an invoked task after %s validation defects',
  async (kind) => {
    const { Schema } = await import('effect');
    const { standardSchemaValidator } = await import('xstate/validation');
    const logic = createEffectLogic({
      validator: standardSchemaValidator(),
      schemas: {
        input: Schema.Number.check(Schema.isGreaterThan(0)),
        output: Schema.String
      },
      effect: () => Effect.succeed(42) as unknown as Effect.Effect<string>
    });
    const machine = setup({ actors: { logic } }).createMachine({
      invoke: { src: 'logic', input: kind === 'input' ? -1 : 1 }
    });
    const actor = await runScoped(createEffectActor(machine));
    const exit = await Effect.runPromise(
      Effect.exit(Effect.timeout(join(actor), '1 second'))
    );
    expect(actor.getSnapshot().error).toBeInstanceOf(EffectFailure);
    expect(Exit.isFailure(exit) && exit.cause.reasons).toMatchObject([
      { _tag: 'Die' }
    ]);
  }
);
