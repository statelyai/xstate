import { createMachine, createActor, initialTransition } from '../src/index';
import { createCallbackLogic } from '../src/actors/callback';
import { z } from 'zod';
import { restoreActor } from '../src/persist/index.ts';

const exampleMachine = createMachine({
  // types: {} as {
  //   events: Events;
  // },
  schemas: {
    events: {
      BAR_EVENT: z.object({}),
      DEEP_EVENT: z.object({}),
      EXTERNAL: z.object({}),
      FOO_EVENT: z.object({}),
      FORBIDDEN_EVENT: z.object({}),
      INERT: z.object({}),
      INTERNAL: z.object({}),
      MACHINE_EVENT: z.object({}),
      P31: z.object({}),
      P32: z.object({}),
      THREE_EVENT: z.object({}),
      TO_THREE: z.object({}),
      TO_TWO: z.object({ foo: z.string() }),
      TO_TWO_MAYBE: z.object({}),
      TO_FINAL: z.object({})
    }
  },
  initial: 'one',
  states: {
    one: {
      on: {
        EXTERNAL: {
          target: 'one',
          reenter: true
        },
        INERT: {},
        INTERNAL: {
          // actions: ['doSomething']
        },
        TO_TWO: { target: 'two' },
        TO_TWO_MAYBE: () => {
          if (true) {
            return { target: 'two' };
          }
        },
        TO_THREE: { target: 'three' },
        FORBIDDEN_EVENT: undefined,
        TO_FINAL: { target: 'success' }
      }
    },
    two: {
      initial: 'deep',
      states: {
        deep: {
          initial: 'foo',
          states: {
            foo: {
              on: {
                FOO_EVENT: { target: 'bar' },
                FORBIDDEN_EVENT: undefined
              }
            },
            bar: {
              on: {
                BAR_EVENT: { target: 'foo' }
              }
            }
          }
        }
      },
      on: {
        DEEP_EVENT: { target: '.' }
      }
    },
    three: {
      type: 'parallel',
      states: {
        first: {
          initial: 'p31',
          states: {
            p31: {
              on: { P31: { target: '.' } }
            }
          }
        },
        guarded: {
          initial: 'p32',
          states: {
            p32: {
              on: { P32: { target: '.' } }
            }
          }
        }
      },
      on: {
        THREE_EVENT: { target: '.' }
      }
    },
    success: {
      type: 'final'
    }
  },
  on: {
    MACHINE_EVENT: { target: '.two' }
  }
});

describe('State', () => {
  it('should expose active state nodes as nodes', () => {
    const snapshot = createActor(exampleMachine).getSnapshot();

    expect(snapshot.nodes.map((node) => node.id)).toEqual(['', 'one']);
    expect('_nodes' in snapshot).toBe(false);
  });

  describe('status', () => {
    it('should show that a machine has not reached its final state', () => {
      expect(createActor(exampleMachine).getSnapshot().status).not.toBe('done');
    });

    it('should show that a machine has reached its final state', () => {
      const actorRef = createActor(exampleMachine).start();
      actorRef.send({ type: 'TO_FINAL' });
      expect(actorRef.getSnapshot().status).toBe('done');
    });
  });

  describe('.can', () => {
    it('should return true for a simple event that results in a transition to a different state', () => {
      const machine = createMachine({
        initial: 'a',
        states: {
          a: {
            on: {
              NEXT: { target: 'b' }
            }
          },
          b: {}
        }
      });

      expect(createActor(machine).getSnapshot().can({ type: 'NEXT' })).toBe(
        true
      );
    });

    it('should return true for an event object that results in a transition to a different state', () => {
      const machine = createMachine({
        initial: 'a',
        states: {
          a: {
            on: {
              NEXT: { target: 'b' }
            }
          },
          b: {}
        }
      });

      expect(createActor(machine).getSnapshot().can({ type: 'NEXT' })).toBe(
        true
      );
    });

    it('should return true for an event object that results in a new action', () => {
      const newAction = () => {};
      const machine = createMachine({
        initial: 'a',
        states: {
          a: {
            on: {
              NEXT: (_, enq) => {
                enq(newAction);
              }
            }
          }
        }
      });

      expect(createActor(machine).getSnapshot().can({ type: 'NEXT' })).toBe(
        true
      );
    });

    it('should return true for an event object that results in a context change', () => {
      const machine = createMachine({
        schemas: {
          context: z.object({
            count: z.number()
          })
        },
        initial: 'a',
        context: { count: 0 },
        states: {
          a: {
            on: {
              NEXT: () => {
                return {
                  context: {
                    count: 1
                  }
                };
              }
            }
          }
        }
      });

      expect(createActor(machine).getSnapshot().can({ type: 'NEXT' })).toBe(
        true
      );
    });

    it('should return true for a reentering self-transition without actions', () => {
      const machine = createMachine({
        initial: 'a',
        states: {
          a: {
            on: {
              EV: { target: 'a' }
            }
          }
        }
      });

      expect(createActor(machine).getSnapshot().can({ type: 'EV' })).toBe(true);
    });

    it('should return true for a reentering self-transition with reentry action', () => {
      const machine = createMachine({
        initial: 'a',
        states: {
          a: {
            entry: () => {},
            on: {
              EV: { target: 'a' }
            }
          }
        }
      });

      expect(createActor(machine).getSnapshot().can({ type: 'EV' })).toBe(true);
    });

    it('should return true for a reentering self-transition with transition action', () => {
      const machine = createMachine({
        initial: 'a',
        states: {
          a: {
            on: {
              EV: (_, enq) => {
                enq(() => {});
                return { target: 'a' };
              }
            }
          }
        }
      });

      expect(createActor(machine).getSnapshot().can({ type: 'EV' })).toBe(true);
    });

    it('should return true for a targetless transition with actions', () => {
      const machine = createMachine({
        initial: 'a',
        states: {
          a: {
            on: {
              EV: (_, enq) => {
                enq(() => {});
              }
            }
          }
        }
      });

      expect(createActor(machine).getSnapshot().can({ type: 'EV' })).toBe(true);
    });

    it('should return false for a forbidden transition', () => {
      const machine = createMachine({
        initial: 'a',
        states: {
          a: {
            on: {
              EV: undefined
            }
          }
        }
      });

      expect(createActor(machine).getSnapshot().can({ type: 'EV' })).toBe(
        false
      );
    });

    it('should return false for an unknown event', () => {
      const machine = createMachine({
        initial: 'a',
        states: {
          a: {
            on: {
              NEXT: { target: 'b' }
            }
          },
          b: {}
        }
      });

      expect(createActor(machine).getSnapshot().can({ type: 'UNKNOWN' })).toBe(
        false
      );
    });

    it('should return true when a guarded transition allows the transition', () => {
      const machine = createMachine({
        initial: 'a',
        states: {
          a: {
            on: {
              CHECK: () => {
                if (true) {
                  return { target: 'b' };
                }
              }
            }
          },
          b: {}
        }
      });

      expect(
        createActor(machine).getSnapshot().can({
          type: 'CHECK'
        })
      ).toBe(true);
    });

    it('should return false when a guarded transition disallows the transition', () => {
      const machine = createMachine({
        initial: 'a',
        states: {
          a: {
            on: {
              CHECK: () => {
                if (1 + 1 !== 2) {
                  return { target: 'b' };
                }
              }
            }
          },
          b: {}
        }
      });

      expect(
        createActor(machine).getSnapshot().can({
          type: 'CHECK'
        })
      ).toBe(false);
    });

    it('should not spawn actors when determining if an event is accepted', () => {
      let spawned = false;
      const machine = createMachine({
        schemas: {
          context: z.object({
            ref: z.any()
          })
        },
        context: {},
        initial: 'a',
        states: {
          a: {
            on: {
              SPAWN: (_, enq) => {
                return {
                  context: {
                    ref: enq.spawn(
                      createCallbackLogic(() => {
                        spawned = true;
                      })
                    )
                  }
                };
              }
            }
          },
          b: {}
        }
      });

      const service = createActor(machine).start();
      service.getSnapshot().can({ type: 'SPAWN' });
      expect(spawned).toBe(false);
    });

    it('should not execute actions when used with non-started actor', () => {
      let executed = false;
      const machine = createMachine({
        on: {
          EVENT: (_, enq) => {
            enq(() => (executed = true));
          }
        }
      });

      const actorRef = createActor(machine);

      expect(actorRef.getSnapshot().can({ type: 'EVENT' })).toBeTruthy();

      expect(executed).toBeFalsy();
    });

    it('should not execute actions when used with started actor', () => {
      let executed = false;
      const machine = createMachine({
        on: {
          EVENT: (_, enq) => {
            enq(() => (executed = true));
          }
        }
      });

      const actorRef = createActor(machine).start();

      expect(actorRef.getSnapshot().can({ type: 'EVENT' })).toBeTruthy();

      expect(executed).toBeFalsy();
    });

    it('should return true when non-first parallel region changes value', () => {
      const machine = createMachine({
        type: 'parallel',
        states: {
          a: {
            initial: 'a1',
            states: {
              a1: {
                id: 'foo',
                on: {
                  // first region doesn't change value here
                  EVENT: { target: ['#foo', '#bar'] }
                }
              }
            }
          },
          b: {
            initial: 'b1',
            states: {
              b1: {},
              b2: {
                id: 'bar'
              }
            }
          }
        }
      });

      expect(
        createActor(machine).getSnapshot().can({ type: 'EVENT' })
      ).toBeTruthy();
    });

    it('should return true when transition targets a state that is already part of the current configuration but the final state value changes', () => {
      const machine = createMachine({
        initial: 'a',
        states: {
          a: {
            id: 'foo',
            initial: 'a1',
            states: {
              a1: {
                on: {
                  NEXT: { target: 'a2' }
                }
              },
              a2: {
                on: {
                  NEXT: { target: '#foo' }
                }
              }
            }
          }
        }
      });

      const actorRef = createActor(machine).start();
      actorRef.send({ type: 'NEXT' });

      expect(actorRef.getSnapshot().can({ type: 'NEXT' })).toBeTruthy();
    });

    it('should evaluate transition functions with self set to the snapshot it was called on', () => {
      const machine = createMachine({
        initial: 'open',
        states: {
          open: {
            on: {
              LOCK: { target: 'locked' },
              APPROVE: ({ self }) => {
                if (self.getSnapshot().matches('open')) {
                  return { target: 'approved' };
                }
              }
            }
          },
          locked: {},
          approved: {}
        }
      });
      const actorRef = createActor(machine).start();
      const openSnapshot = actorRef.getSnapshot();

      expect(openSnapshot.can({ type: 'APPROVE' })).toBe(true);

      actorRef.send({ type: 'LOCK' });

      expect(openSnapshot.can({ type: 'APPROVE' })).toBe(true);
      expect(actorRef.getSnapshot().value).toBe('locked');
    });

    it('checks the live registry for the current snapshot and the captured registry for earlier snapshots', () => {
      const child = createMachine({
        initial: 'idle',
        states: {
          idle: { on: { ADVANCE: { target: 'waiting' } } },
          waiting: {},
          done: {}
        },
        on: {
          WITH: ({ system }) => {
            if (system.get('sibling')) return { target: '.done' };
          },
          WITHOUT: ({ system }) => {
            if (!system.get('sibling')) return { target: '.done' };
          }
        }
      });
      const parent = createActor(
        createMachine({
          invoke: { id: 'child', src: child },
          initial: 'together',
          states: {
            together: {
              invoke: { src: createMachine({}), registryKey: 'sibling' },
              on: { REMOVE: { target: 'alone' } }
            },
            alone: {}
          }
        })
      ).start();
      const ref = parent.getSnapshot().children.child!;
      const earlier = ref.getSnapshot();
      const withSibling = { type: 'WITH' } as const;
      const withoutSibling = { type: 'WITHOUT' } as const;
      ref.send({ type: 'ADVANCE' });
      const current = ref.getSnapshot();
      expect(current.can(withSibling)).toBe(true);

      parent.send({ type: 'REMOVE' });
      expect(ref.getSnapshot()).toBe(current);
      expect(earlier.can(withSibling)).toBe(true);
      expect(earlier.check(withSibling).status).toBe('accepted');
      expect(current.can(withSibling)).toBe(false);
      expect(current.check(withSibling).status).toBe('unhandled');
      expect(current.can(withoutSibling)).toBe(true);
      expect(current.check(withoutSibling).status).toBe('accepted');
      ref.send(withSibling);
      expect(ref.getSnapshot().value).toBe('waiting');
      ref.send(withoutSibling);
      expect(ref.getSnapshot().value).toBe('done');
      parent.stop();
    });

    it('agrees with send() after system.stopActor() removes a child from the registry', () => {
      const machine = createMachine({
        invoke: {
          id: 'child',
          src: createMachine({}),
          registryKey: 'worker'
        },
        initial: 'idle',
        states: {
          idle: { on: { ADVANCE: { target: 'waiting' } } },
          waiting: {},
          done: {}
        },
        on: {
          WITH: ({ system }) => {
            if (system.get('worker')) return { target: '.done' };
          },
          WITHOUT: ({ system }) => {
            if (!system.get('worker')) return { target: '.done' };
          }
        }
      });
      const withWorker = { type: 'WITH' } as const;
      const withoutWorker = { type: 'WITHOUT' } as const;
      const [pure] = initialTransition(machine);
      const actor = createActor(machine).start();
      const earlier = actor.getSnapshot();
      actor.send({ type: 'ADVANCE' });
      const current = actor.getSnapshot();
      expect(current.can(withWorker)).toBe(true);
      expect(current.can(withoutWorker)).toBe(false);

      actor.system.stopActor(current.children.child!);
      expect(actor.getSnapshot()).toBe(current);
      expect(actor.system.get('worker')).toBeUndefined();

      // Pure and earlier snapshots keep the child they captured.
      for (const snapshot of [pure, earlier]) {
        expect(snapshot.can(withWorker)).toBe(true);
        expect(snapshot.check(withWorker).status).toBe('accepted');
        expect(snapshot.can(withoutWorker)).toBe(false);
        expect(snapshot.check(withoutWorker).status).toBe('unhandled');
      }

      // The current snapshot sees what the next event will see.
      expect(current.can(withWorker)).toBe(false);
      expect(current.check(withWorker).status).toBe('unhandled');
      actor.send(withWorker);
      expect(actor.getSnapshot().value).toBe('waiting');

      expect(current.can(withoutWorker)).toBe(true);
      expect(current.check(withoutWorker).status).toBe('accepted');
      actor.send(withoutWorker);
      expect(actor.getSnapshot().value).toBe('done');
      actor.stop();
    });

    it('should evaluate transition functions with the system and parent of the actor', () => {
      const childMachine = createMachine({
        on: {
          GO: ({ system, parent }) => {
            if (system.get('sibling') && parent) {
              return { target: '.done' };
            }
          }
        },
        initial: 'idle',
        states: { idle: {}, done: {} }
      });
      const parentMachine = createMachine({
        invoke: [
          { src: createMachine({}), registryKey: 'sibling' },
          { id: 'child', src: childMachine }
        ]
      });
      const actorRef = createActor(parentMachine).start();
      const childRef = actorRef.getSnapshot().children.child!;

      expect(childRef.getSnapshot().can({ type: 'GO' })).toBe(true);
      expect(childRef.getSnapshot().value).toBe('idle');
    });
  });

  describe('.hasTag', () => {
    it('should be able to check a tag after recreating a persisted state', () => {
      const machine = createMachine({
        initial: 'a',
        states: {
          a: {
            tags: ['foo']
          }
        }
      });

      const actorRef = createActor(machine).start();
      const persistedState = actorRef.getPersistedSnapshot();
      actorRef.stop();
      const restoredSnapshot = restoreActor(
        machine,
        persistedState
      ).getSnapshot();

      expect(restoredSnapshot.hasTag('foo')).toBe(true);
    });
  });

  describe('.status', () => {
    it("should be 'stopped' after a running actor gets stopped", () => {
      const snapshot = createActor(createMachine({}))
        .start()
        .stop()
        .getSnapshot();
      expect(snapshot.status).toBe('stopped');
    });
  });
});

it.each(['__proto__', 'constructor', 'toString'])(
  'transitions from a state named %s in a JSON config',
  (key) => {
    const machine = createMachine(
      JSON.parse(
        JSON.stringify({
          initial: key,
          states: {
            [key]: { on: { GO: { target: 'done' } } },
            done: { type: 'final' }
          }
        })
      )
    );
    const actor = createActor(machine);
    const error = vi.fn();
    actor.subscribe({ error });
    actor.start();
    expect(Object.hasOwn(machine.root.states, key)).toBe(true);
    actor.send({ type: 'GO' });
    expect(actor.getSnapshot().status).toBe('done');
    expect(error).not.toHaveBeenCalled();
  }
);

it.each(['done', 'error', 'stopped'] as const)(
  'can() rejects events on %s snapshots without evaluating transitions',
  (status) => {
    const evaluate = vi.fn(() => {
      throw new Error('must not run');
    });
    const machine = createMachine({ on: { GO: evaluate } });
    const snapshot = createActor(machine).getSnapshot();
    const terminal = { ...snapshot, status };
    expect(terminal.can({ type: 'GO' })).toBe(false);
    expect(evaluate).not.toHaveBeenCalled();
  }
);

it('can() propagates evaluation errors without invoking state error recovery', () => {
  const error = new Error('guard failed');
  const recover = vi.fn(() => ({ target: 'recovered' }));
  const machine = createMachine({
    initial: 'idle',
    states: {
      idle: {
        on: {
          GO: () => {
            throw error;
          }
        },
        onError: recover
      },
      recovered: {}
    }
  });
  const actor = createActor(machine).start();
  expect(() => actor.getSnapshot().can({ type: 'GO' })).toThrow(error);
  expect(actor.getSnapshot().value).toBe('idle');
  expect(recover).not.toHaveBeenCalled();
  actor.send({ type: 'GO' });
  expect(actor.getSnapshot().value).toBe('recovered');
  actor.stop();
});
