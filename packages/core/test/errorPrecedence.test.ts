import { setTimeout as sleep } from 'node:timers/promises';
import {
  AnyActor,
  createStepLogic,
  terminateActor,
  deliverEvent,
  createActor,
  createAsyncLogic,
  createCallbackLogic,
  createMachine
} from '../src/index.ts';
import { reportUnhandledError } from '../src/reportUnhandledError.ts';

vi.mock('../src/reportUnhandledError.ts', () => ({
  reportUnhandledError: vi.fn()
}));

const reported = vi.mocked(reportUnhandledError);

beforeEach(() => {
  reported.mockClear();
});

const boom = new Error('boom');

/**
 * Error-handling precedence contract. An error raised while an actor runs is
 * resolved by the first applicable step:
 *
 * 1. The nearest enclosing state's `onError` (the actor stays active).
 * 2. Subscribers with an `error` observer.
 * 3. `reportUnhandledError` (once) when any non-passive subscriber lacks an
 *    `error` observer, even if other subscribers received the error.
 */
describe('error precedence', () => {
  it('(a) an execution error recovered by state-level onError does not reach subscribers', async () => {
    const actor = createActor(
      createMachine({
        initial: 'active',
        states: {
          active: {
            on: {
              FAIL: () => {
                throw boom;
              }
            },
            onError: { target: 'recovered' }
          },
          recovered: {}
        }
      })
    );
    const error = vi.fn();
    actor.subscribe({ error });
    actor.start();
    actor.send({ type: 'FAIL' });
    await sleep(0);

    expect(actor.getSnapshot().status).toBe('active');
    expect(actor.getSnapshot().value).toBe('recovered');
    expect(error).not.toHaveBeenCalled();
    expect(reported).not.toHaveBeenCalled();
  });

  it('(b) the nearest enclosing ancestor onError wins', () => {
    const handledBy = vi.fn();
    const actor = createActor(
      createMachine({
        initial: 'outer',
        onError: () => {
          handledBy('root');
          return {};
        },
        states: {
          outer: {
            initial: 'middle',
            onError: () => {
              handledBy('outer');
              return {};
            },
            states: {
              middle: {
                initial: 'leaf',
                onError: () => {
                  handledBy('middle');
                  return {};
                },
                states: {
                  leaf: {
                    on: {
                      FAIL: () => {
                        throw boom;
                      }
                    }
                  }
                }
              }
            }
          }
        }
      })
    ).start();
    actor.send({ type: 'FAIL' });

    expect(actor.getSnapshot().status).toBe('active');
    expect(handledBy.mock.calls).toEqual([['middle']]);
  });

  it('(c) an unrecovered error goes to an error observer and is not reported globally', async () => {
    const actor = createActor(
      createMachine({
        on: {
          FAIL: () => {
            throw boom;
          }
        }
      })
    );
    const error = vi.fn();
    actor.subscribe({ error });
    actor.start();
    actor.send({ type: 'FAIL' });
    await sleep(10);

    expect(actor.getSnapshot().status).toBe('error');
    expect(error).toHaveBeenCalledExactlyOnceWith(boom);
    expect(reported).not.toHaveBeenCalled();
  });

  it('(d) an unrecovered error without an error observer is reported once', async () => {
    const actor = createActor(
      createMachine({
        on: {
          FAIL: () => {
            throw boom;
          }
        }
      })
    );
    actor.subscribe({ next: () => {} });
    actor.start();
    actor.send({ type: 'FAIL' });
    await sleep(10);

    expect(actor.getSnapshot().status).toBe('error');
    expect(reported).toHaveBeenCalledExactlyOnceWith(boom);
  });

  it('(e) a late error observer receives the error and suppresses a pending report', async () => {
    const actor = createActor(
      createMachine({
        on: {
          FAIL: () => {
            throw boom;
          }
        }
      })
    ).start();
    actor.send({ type: 'FAIL' });

    actor.subscribe({ next: () => {} });
    const error = vi.fn();
    actor.subscribe({ error });

    expect(error).toHaveBeenCalledExactlyOnceWith(boom);
    await sleep(0);
    expect(reported).not.toHaveBeenCalled();
  });

  it('(f) a throwing subscribe observer or on() listener does not kill the actor', () => {
    const actor = createActor(
      createMachine({
        initial: 'a',
        states: {
          a: {
            on: {
              NEXT: (_, enq) => {
                enq.emit({ type: 'moved' });
                return { target: 'b' };
              }
            }
          },
          b: {
            on: { NEXT: { target: 'a' } }
          }
        }
      })
    );
    const observerError = new Error('observer');
    const listenerError = new Error('listener');
    actor.subscribe(() => {
      throw observerError;
    });
    actor.on('moved', () => {
      throw listenerError;
    });
    actor.start();
    actor.send({ type: 'NEXT' });
    actor.send({ type: 'NEXT' });

    expect(actor.getSnapshot().status).toBe('active');
    expect(actor.getSnapshot().value).toBe('a');
    expect(reported).toHaveBeenCalledWith(observerError);
    expect(reported).toHaveBeenCalledWith(listenerError);
  });

  it('(g) a parent error stops all of its invoked and spawned children', () => {
    const child = createMachine({});
    const actor = createActor(
      createMachine({
        invoke: { id: 'invoked', src: child },
        entry: (_, enq) => {
          enq.spawn(child, { id: 'spawned' });
        },
        on: {
          FAIL: () => {
            throw boom;
          }
        }
      })
    );
    actor.subscribe({ error: () => {} });
    actor.start();
    const { invoked, spawned } = actor.getSnapshot().children as Record<
      string,
      any
    >;
    expect(invoked.getSnapshot().status).toBe('active');
    expect(spawned.getSnapshot().status).toBe('active');

    actor.send({ type: 'FAIL' });

    expect(actor.getSnapshot().status).toBe('error');
    expect(invoked.getSnapshot().status).toBe('stopped');
    expect(spawned.getSnapshot().status).toBe('stopped');
  });

  it("(h) an invoke failure in one parallel region is recovered by that region's onError without exiting siblings", () => {
    const siblingExit = vi.fn();
    const actor = createActor(
      createMachine({
        type: 'parallel',
        states: {
          left: {
            initial: 'working',
            states: {
              working: {
                invoke: {
                  src: createCallbackLogic(() => {
                    throw boom;
                  })
                }
              },
              failed: {}
            },
            onError: { target: '.failed' }
          },
          right: {
            initial: 'idle',
            states: {
              idle: { exit: siblingExit }
            }
          }
        }
      })
    ).start();

    expect(actor.getSnapshot().status).toBe('active');
    expect(actor.getSnapshot().value).toEqual({
      left: 'failed',
      right: 'idle'
    });
    expect(siblingExit).not.toHaveBeenCalled();
  });

  it('(i) an invoked child failure is delivered as xstate.error.actor for that child id', async () => {
    const received = vi.fn();
    const actor = createActor(
      createMachine({
        invoke: {
          id: 'fetcher',
          src: createAsyncLogic({
            run: async () => {
              throw boom;
            }
          })
        },
        on: {
          'xstate.error.actor': {
            matches: { actorId: 'fetcher' },
            to: ({ event }) => {
              received(event);
              return {};
            }
          }
        }
      })
    ).start();
    await sleep(0);

    expect(actor.getSnapshot().status).toBe('active');
    expect(received).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: 'xstate.error.actor',
        actorId: 'fetcher',
        error: boom
      })
    );
  });

  it('(j) mixed subscribers: error observer receives it and reportUnhandledError fires once', async () => {
    const actor = createActor(
      createMachine({
        on: {
          FAIL: () => {
            throw boom;
          }
        }
      })
    );
    const error = vi.fn();
    actor.subscribe({ error });
    actor.subscribe({ next: () => {} });
    actor.start();
    actor.send({ type: 'FAIL' });
    await sleep(10);

    expect(actor.getSnapshot().status).toBe('error');
    expect(error).toHaveBeenCalledExactlyOnceWith(boom);
    expect(reported).toHaveBeenCalledExactlyOnceWith(boom);

    actor.subscribe({ next: () => {} });
    actor.subscribe({ next: () => {}, passive: true });
    await sleep(0);

    expect(reported).toHaveBeenCalledExactlyOnceWith(boom);
  });

  it('(k) invoked child with only a passive observer delegates error to parent onError without global report', async () => {
    const childMachine = createMachine({
      on: {
        FAIL: () => {
          throw boom;
        }
      }
    });
    const parent = createActor(
      createMachine({
        initial: 'working',
        states: {
          working: {
            invoke: {
              id: 'child',
              src: childMachine,
              onError: { target: 'recovered' }
            }
          },
          recovered: {}
        }
      })
    ).start();
    const child = parent.getSnapshot().children.child as any;
    const passiveError = vi.fn();
    child.subscribe({ next: () => {}, error: passiveError, passive: true });

    child.send({ type: 'FAIL' });
    await sleep(10);

    expect(parent.getSnapshot().status).toBe('active');
    expect(parent.getSnapshot().value).toBe('recovered');
    expect(child.getSnapshot().status).toBe('error');
    expect(passiveError).toHaveBeenCalledExactlyOnceWith(boom);
    expect(reported).not.toHaveBeenCalled();
  });

  it('(l) invoked child with only a passive observer reports once via parent when parent lacks onError', async () => {
    const childMachine = createMachine({
      on: {
        FAIL: () => {
          throw boom;
        }
      }
    });
    const parent = createActor(
      createMachine({
        invoke: {
          id: 'child',
          src: childMachine
        }
      })
    ).start();
    const child = parent.getSnapshot().children.child as any;
    const passiveError = vi.fn();
    child.subscribe({ next: () => {}, error: passiveError, passive: true });

    child.send({ type: 'FAIL' });
    await sleep(10);

    expect(parent.getSnapshot().status).toBe('error');
    expect(child.getSnapshot().status).toBe('error');
    expect(passiveError).toHaveBeenCalledExactlyOnceWith(boom);
    expect(reported).toHaveBeenCalledExactlyOnceWith(boom);
  });

  it('(m) root actor with only a passive observer still reports unhandled error once', async () => {
    const failingMachine = createMachine({
      on: {
        FAIL: () => {
          throw boom;
        }
      }
    });

    const actorWithErrorObserver = createActor(failingMachine);
    const passiveError = vi.fn();
    actorWithErrorObserver.subscribe({ error: passiveError, passive: true });
    actorWithErrorObserver.start();
    actorWithErrorObserver.send({ type: 'FAIL' });
    await sleep(10);

    expect(actorWithErrorObserver.getSnapshot().status).toBe('error');
    expect(passiveError).toHaveBeenCalledExactlyOnceWith(boom);
    expect(reported).toHaveBeenCalledExactlyOnceWith(boom);

    reported.mockClear();

    const actorWithNextObserver = createActor(failingMachine);
    actorWithNextObserver.subscribe({ next: () => {}, passive: true });
    actorWithNextObserver.start();
    actorWithNextObserver.send({ type: 'FAIL' });
    await sleep(10);

    expect(actorWithNextObserver.getSnapshot().status).toBe('error');
    expect(reported).toHaveBeenCalledExactlyOnceWith(boom);
  });

  it('(n) mixed active and passive observers preserve active error-reporting semantics on root and child', async () => {
    const failingMachine = createMachine({
      on: {
        FAIL: () => {
          throw boom;
        }
      }
    });

    const rootHandled = createActor(failingMachine);
    const rootActiveError = vi.fn();
    const rootPassiveError = vi.fn();
    rootHandled.subscribe({ error: rootActiveError });
    rootHandled.subscribe({ error: rootPassiveError, passive: true });
    rootHandled.start();
    rootHandled.send({ type: 'FAIL' });
    await sleep(10);

    expect(rootActiveError).toHaveBeenCalledExactlyOnceWith(boom);
    expect(rootPassiveError).toHaveBeenCalledExactlyOnceWith(boom);
    expect(reported).not.toHaveBeenCalled();

    const rootUnhandled = createActor(failingMachine);
    const rootUnhandledPassiveError = vi.fn();
    rootUnhandled.subscribe({ next: () => {} });
    rootUnhandled.subscribe({
      error: rootUnhandledPassiveError,
      passive: true
    });
    rootUnhandled.start();
    rootUnhandled.send({ type: 'FAIL' });
    await sleep(10);

    expect(rootUnhandledPassiveError).toHaveBeenCalledExactlyOnceWith(boom);
    expect(reported).toHaveBeenCalledExactlyOnceWith(boom);

    reported.mockClear();

    const makeParent = () =>
      createActor(
        createMachine({
          initial: 'working',
          states: {
            working: {
              invoke: {
                id: 'child',
                src: failingMachine,
                onError: { target: 'recovered' }
              }
            },
            recovered: {}
          }
        })
      ).start();

    const parentWithActiveError = makeParent();
    const childWithActiveError = parentWithActiveError.getSnapshot().children
      .child as any;
    const childActiveError = vi.fn();
    const childPassiveError = vi.fn();
    childWithActiveError.subscribe({ error: childActiveError });
    childWithActiveError.subscribe({ error: childPassiveError, passive: true });
    childWithActiveError.send({ type: 'FAIL' });
    await sleep(10);

    expect(parentWithActiveError.getSnapshot().value).toBe('recovered');
    expect(childActiveError).toHaveBeenCalledExactlyOnceWith(boom);
    expect(childPassiveError).toHaveBeenCalledExactlyOnceWith(boom);
    expect(reported).not.toHaveBeenCalled();

    const parentWithActiveNext = makeParent();
    const childWithActiveNext = parentWithActiveNext.getSnapshot().children
      .child as any;
    const childUnhandledPassiveError = vi.fn();
    childWithActiveNext.subscribe({ next: () => {} });
    childWithActiveNext.subscribe({
      error: childUnhandledPassiveError,
      passive: true
    });
    childWithActiveNext.send({ type: 'FAIL' });
    await sleep(10);

    expect(parentWithActiveNext.getSnapshot().value).toBe('recovered');
    expect(childUnhandledPassiveError).toHaveBeenCalledExactlyOnceWith(boom);
    expect(reported).toHaveBeenCalledExactlyOnceWith(boom);
  });

  it('(o) child cleanup error while parent fails is reported when child has no active observer', async () => {
    const parentErr = new Error('parent failed');
    const cleanupErr = new Error('cleanup failed');
    const makeParent = () =>
      createActor(
        createMachine({
          invoke: {
            id: 'child',
            src: createCallbackLogic(() => () => {
              throw cleanupErr;
            })
          },
          on: {
            FAIL: () => {
              throw parentErr;
            }
          }
        })
      ).start();

    const parentPassive = makeParent();
    const childPassive = parentPassive.getSnapshot().children.child as any;
    const passiveError = vi.fn();
    childPassive.subscribe({
      next: () => {},
      error: passiveError,
      passive: true
    });
    parentPassive.send({ type: 'FAIL' });
    await sleep(10);

    expect(parentPassive.getSnapshot().status).toBe('error');
    expect(childPassive.getSnapshot().status).toBe('error');
    expect(passiveError).toHaveBeenCalledExactlyOnceWith(cleanupErr);
    expect(reported).toHaveBeenCalledTimes(2);
    expect(reported).toHaveBeenCalledWith(parentErr);
    expect(reported).toHaveBeenCalledWith(cleanupErr);

    reported.mockClear();

    const parentUnobserved = makeParent();
    const childUnobserved = parentUnobserved.getSnapshot().children
      .child as any;
    parentUnobserved.send({ type: 'FAIL' });
    await sleep(10);

    expect(parentUnobserved.getSnapshot().status).toBe('error');
    expect(childUnobserved.getSnapshot().status).toBe('error');
    expect(reported).toHaveBeenCalledTimes(2);
    expect(reported).toHaveBeenCalledWith(parentErr);
    expect(reported).toHaveBeenCalledWith(cleanupErr);
  });

  it('(p) child cleanup error during parent.stop() is reported unless child has an active error observer', async () => {
    const cleanupErr = new Error('cleanup on stop');
    const makeParent = () =>
      createActor(
        createMachine({
          invoke: {
            id: 'child',
            src: createCallbackLogic(() => () => {
              throw cleanupErr;
            })
          }
        })
      ).start();

    const parentPassive = makeParent();
    const childPassive = parentPassive.getSnapshot().children.child as any;
    const passiveError = vi.fn();
    childPassive.subscribe({
      next: () => {},
      error: passiveError,
      passive: true
    });
    parentPassive.stop();
    await sleep(10);

    expect(parentPassive.getSnapshot().status).toBe('stopped');
    expect(childPassive.getSnapshot().status).toBe('error');
    expect(passiveError).toHaveBeenCalledExactlyOnceWith(cleanupErr);
    expect(reported).toHaveBeenCalledExactlyOnceWith(cleanupErr);

    reported.mockClear();

    const parentUnobserved = makeParent();
    const childUnobserved = parentUnobserved.getSnapshot().children
      .child as any;
    parentUnobserved.stop();
    await sleep(10);

    expect(parentUnobserved.getSnapshot().status).toBe('stopped');
    expect(childUnobserved.getSnapshot().status).toBe('error');
    expect(reported).toHaveBeenCalledExactlyOnceWith(cleanupErr);

    reported.mockClear();

    const parentActiveError = makeParent();
    const childActiveError = parentActiveError.getSnapshot().children
      .child as any;
    const activeError = vi.fn();
    childActiveError.subscribe({ error: activeError });
    parentActiveError.stop();
    await sleep(10);

    expect(parentActiveError.getSnapshot().status).toBe('stopped');
    expect(childActiveError.getSnapshot().status).toBe('error');
    expect(activeError).toHaveBeenCalledExactlyOnceWith(cleanupErr);
    expect(reported).not.toHaveBeenCalled();
  });
});

it.each([true, false])(
  'delegates cleanup failure after same-ID reentry (handled: %s)',
  async (handled) => {
    const failed = new Error('cleanup');
    const parent = createActor(
      createMachine({
        initial: 'active',
        ...(handled && { onError: { target: '.recovered' } }),
        states: {
          recovered: {},
          active: {
            invoke: {
              id: 'child',
              src: createCallbackLogic(() => () => {
                throw failed;
              })
            },
            on: { AGAIN: { target: 'active', reenter: true } }
          }
        }
      })
    ).start();
    const first = parent.getSnapshot().children.child!;
    parent.send({ type: 'AGAIN' });
    await sleep(10);
    expect(parent.getSnapshot().children.child).not.toBe(first);
    if (handled) {
      expect(parent.getSnapshot().value).toBe('recovered');
      expect(reported).not.toHaveBeenCalled();
    } else {
      expect(parent.getSnapshot().status).toBe('active');
      expect(parent.getSnapshot().children.child!.getSnapshot().status).toBe(
        'active'
      );
      expect(reported).toHaveBeenCalledExactlyOnceWith(failed);
    }
    parent.getSnapshot().children.child?.subscribe({ error: () => {} });
    parent.stop();
  }
);

it.each(['stop', 'observe'] as const)(
  'keeps delayed error reporting when a passive callback requests %s',
  async (mode) => {
    const cause = new Error('cleanup');
    const parent = createActor(
      createMachine({
        initial: 'active',
        states: {
          active: {
            invoke: {
              id: 'child',
              src: createCallbackLogic(() => () => {
                throw cause;
              })
            },
            on: { AGAIN: { target: 'active', reenter: true } }
          }
        }
      })
    ).start();
    const child = parent.getSnapshot().children.child!;
    const observed = vi.fn();
    child.subscribe({
      passive: true,
      error: () => {
        if (mode === 'stop') parent.stop();
        else child.subscribe({ error: observed });
      }
    });
    parent.send({ type: 'AGAIN' });
    await sleep(10);
    if (mode === 'observe') {
      expect(observed).toHaveBeenCalledExactlyOnceWith(cause);
      expect(reported).not.toHaveBeenCalled();
    } else expect(reported).toHaveBeenCalledWith(cause);
    parent.getSnapshot().children.child?.subscribe({ error: () => {} });
    parent.stop();
  }
);

it.each([true, false])(
  'observes child errors under a step parent (handled: %s)',
  async (handled) => {
    const parent = createActor(
      createStepLogic({
        context: NaN,
        run: ({ event }) => {
          if (handled && event.type === 'xstate.error.actor')
            return { context: 1 };
        }
      })
    ).start();
    const child = (parent as AnyActor).system.createActorRef(
      createMachine({
        on: {
          FAIL: () => {
            throw boom;
          }
        }
      }),
      { parent: parent as AnyActor }
    );
    child.subscribe({ passive: true, error: () => {} });
    child.start();
    child.send({ type: 'FAIL' });
    await sleep(10);
    expect(parent.getSnapshot().status).toBe('active');
    expect(parent.getSnapshot().context).toBe(handled ? 1 : NaN);
    if (handled) expect(reported).not.toHaveBeenCalled();
    else expect(reported).toHaveBeenCalledExactlyOnceWith(boom);
    parent.stop();
  }
);

it('reports a child error only once when the parent rethrows it', async () => {
  const parent = createActor(
    createMachine({
      invoke: {
        id: 'child',
        src: createMachine({
          on: {
            FAIL: () => {
              throw boom;
            }
          }
        }),
        onError: ({ event }) => {
          throw event.error;
        }
      }
    })
  ).start();
  const child = parent.getSnapshot().children.child!;
  child.subscribe({ passive: true, error: () => {} });
  child.send({ type: 'FAIL' });
  await sleep(10);
  expect(parent.getSnapshot().status).toBe('error');
  expect(reported).toHaveBeenCalledExactlyOnceWith(boom);
});

it('waits for asynchronous parent recovery before reporting a child error', async () => {
  const parent = createActor(
    createMachine({
      initial: 'working',
      states: {
        working: {
          invoke: {
            id: 'child',
            src: createMachine({
              on: {
                FAIL: () => {
                  throw boom;
                }
              }
            }),
            onError: { target: 'recovered' }
          }
        },
        recovered: {}
      }
    })
  ).start();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  parent.system.runtime = {
    async sendEvent(source, target, event) {
      if (event.type === 'xstate.error.actor') await gate;
      deliverEvent(source, target, event);
    }
  };
  const child = parent.getSnapshot().children.child!;
  child.subscribe({ passive: true, error: () => {} });
  child.send({ type: 'FAIL' });
  await sleep(10);
  expect(parent.getSnapshot().value).toBe('working');
  release();
  await sleep(10);
  expect(parent.getSnapshot().value).toBe('recovered');
  expect(reported).not.toHaveBeenCalled();
  parent.stop();
});

it('reports a passive child failure ignored by a callback parent', async () => {
  const parent = createActor(createCallbackLogic(() => {})).start();
  const child = (parent as AnyActor).system.createActorRef(
    createMachine({
      on: {
        FAIL: () => {
          throw boom;
        }
      }
    }),
    { parent: parent as AnyActor }
  );
  child.subscribe({ passive: true, error: () => {} });
  child.start();
  child.send({ type: 'FAIL' });
  await sleep(10);
  expect(reported).toHaveBeenCalledExactlyOnceWith(boom);
  parent.stop();
});

it('reports the original child error if the runtime throws during delivery', async () => {
  const deliveryFailure = new Error('delivery failed');
  const parent = createActor(
    createMachine({
      invoke: {
        id: 'child',
        src: createMachine({
          on: {
            FAIL: () => {
              throw boom;
            }
          }
        })
      }
    })
  ).start();
  parent.system.runtime = {
    sendEvent(source, target, event) {
      if (event.type === 'xstate.error.actor') throw deliveryFailure;
      deliverEvent(source, target, event);
    }
  };
  const child = parent.getSnapshot().children.child!;
  child.subscribe({ passive: true, error: () => {} });
  expect(() => child.send({ type: 'FAIL' })).toThrow(deliveryFailure);
  await sleep(10);
  expect(reported).toHaveBeenCalledExactlyOnceWith(boom);
  parent.stop();
});

it('keeps the child failure when a step validator rejects the event', async () => {
  const parent = createActor(
    createStepLogic({
      context: 0,
      validator: {
        check: (request) =>
          request.kind === 'event' &&
          request.event.type === 'xstate.error.actor'
            ? new Error('invalid event')
            : undefined
      },
      run: () => {}
    })
  ).start();
  const child = (parent as AnyActor).system.createActorRef(
    createMachine({
      on: {
        FAIL: () => {
          throw boom;
        }
      }
    }),
    { parent: parent as AnyActor }
  );
  child.subscribe({ passive: true, error: () => {} });
  child.start();
  child.send({ type: 'FAIL' });
  await sleep(10);
  expect(reported).toHaveBeenCalledExactlyOnceWith(boom);
  parent.stop();
});

it('reports the child failure as well as a different runtime termination error', async () => {
  const cause = new Error('termination failed');
  const parent = createActor(
    createMachine({
      invoke: {
        id: 'child',
        src: createMachine({
          on: {
            FAIL: () => {
              throw boom;
            }
          }
        })
      }
    })
  ).start();
  parent.system.runtime = {
    terminateActor(actor, result) {
      if (actor === parent) throw cause;
      terminateActor(actor, result);
    }
  };
  const child = parent.getSnapshot().children.child!;
  child.subscribe({ passive: true, error: () => {} });
  child.send({ type: 'FAIL' });
  await sleep(10);
  expect(reported).toHaveBeenCalledWith(cause);
  expect(reported).toHaveBeenCalledWith(boom);
  expect(reported).toHaveBeenCalledTimes(2);
});

it('counts an emitted event named @xstate.deadLetter as a user effect', async () => {
  const parent = createActor(
    createStepLogic({
      context: 0,
      run: ({ event }, enq) => {
        if (event.type === 'xstate.error.actor')
          enq.emit({ type: '@xstate.deadLetter' });
      }
    })
  ).start();
  const emitted = vi.fn();
  parent.on('@xstate.deadLetter', emitted);
  const child = (parent as AnyActor).system.createActorRef(
    createMachine({
      on: {
        FAIL: () => {
          throw boom;
        }
      }
    }),
    { parent: parent as AnyActor }
  );
  child.subscribe({ passive: true, error: () => {} });
  child.start();
  child.send({ type: 'FAIL' });
  await sleep(10);
  expect(emitted).toHaveBeenCalledTimes(1);
  expect(reported).not.toHaveBeenCalled();
  parent.stop();
});

it('retains the child failure when deferred parent work fails with another error', async () => {
  const cause = new Error('deferred failure');
  const snapshot = {
    status: 'active' as const,
    context: 0,
    output: undefined,
    error: undefined
  };
  const parent = createActor({
    getInitialSnapshot: () => snapshot,
    initialTransition: () => [snapshot, []],
    transition: (state, event, scope) => {
      if (event.type !== 'xstate.error.actor') return [state, []];
      scope.defer(() => {
        throw cause;
      });
      return [{ ...state, context: 1 }, []];
    },
    getPersistedSnapshot: (value: typeof snapshot) => value
  }).start();
  const child = (parent as AnyActor).system.createActorRef(
    createMachine({
      on: {
        FAIL: () => {
          throw boom;
        }
      }
    }),
    { parent: parent as AnyActor }
  );
  child.subscribe({ passive: true, error: () => {} });
  child.start();
  child.send({ type: 'FAIL' });
  await sleep(10);
  expect(reported).toHaveBeenCalledWith(cause);
  expect(reported).toHaveBeenCalledWith(boom);
  expect(reported).toHaveBeenCalledTimes(2);
});

it.each([
  { change: 'sets', patch: { lastError: boom }, handled: true },
  { change: 'does not change', patch: {}, handled: false }
])(
  'observes child errors when custom parent logic $change a snapshot field',
  async ({ patch, handled }) => {
    const snapshot = {
      status: 'active' as const,
      output: undefined,
      error: undefined,
      lastError: undefined as unknown
    };
    const parent = createActor({
      getInitialSnapshot: () => snapshot,
      initialTransition: () => [snapshot, []],
      transition: (state, event) => [
        event.type === 'xstate.error.actor' ? { ...state, ...patch } : state,
        []
      ],
      getPersistedSnapshot: (value: typeof snapshot) => value
    }).start();
    const child = (parent as AnyActor).system.createActorRef(
      createMachine({
        on: {
          FAIL: () => {
            throw boom;
          }
        }
      }),
      { parent: parent as AnyActor }
    );
    child.subscribe({ passive: true, error: () => {} });
    child.start();
    child.send({ type: 'FAIL' });
    await sleep(10);
    expect(parent.getSnapshot()).not.toBe(snapshot);
    if (handled) expect(reported).not.toHaveBeenCalled();
    else expect(reported).toHaveBeenCalledExactlyOnceWith(boom);
    parent.stop();
  }
);
