import {
  transition,
  createActor,
  createMachine,
  createCallbackLogic
} from '../src/index';
import { trackEntries } from './utils';
import { StateNode } from '../src/StateNode';
import { restoreActor } from '../src/persist/index.ts';

describe('history states', () => {
  it('rejects a history state without a non-empty default target at runtime', () => {
    expect(() =>
      (createMachine as any)({
        initial: 'on',
        states: {
          on: {
            initial: 'active',
            states: {
              active: {},
              history: { type: 'history' }
            }
          }
        }
      })
    ).toThrow('History state "on.history" must declare a non-empty `target`.');
  });

  it('should go to the most recently visited state (explicit shallow history type)', () => {
    const machine = createMachine({
      initial: 'on',
      states: {
        on: {
          initial: 'first',
          states: {
            first: {
              on: { SWITCH: { target: 'second' } }
            },
            second: {},
            hist: {
              type: 'history',
              history: 'shallow',
              target: 'first'
            }
          },
          on: {
            POWER: { target: 'off' }
          }
        },
        off: {
          on: { POWER: { target: 'on.hist' } }
        }
      }
    });

    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'SWITCH' });
    actorRef.send({ type: 'POWER' });
    actorRef.send({ type: 'POWER' });

    expect(actorRef.getSnapshot().value).toEqual({ on: 'second' });
  });

  it('should go to the most recently visited state (no explicit history type)', () => {
    const machine = createMachine({
      initial: 'on',
      states: {
        on: {
          initial: 'first',
          states: {
            first: {
              on: { SWITCH: { target: 'second' } }
            },
            second: {},
            hist: {
              type: 'history',
              target: 'first'
            }
          },
          on: {
            POWER: { target: 'off' }
          }
        },
        off: {
          on: { POWER: { target: 'on.hist' } }
        }
      }
    });
    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'SWITCH' });
    actorRef.send({ type: 'POWER' });
    actorRef.send({ type: 'POWER' });

    expect(actorRef.getSnapshot().value).toEqual({ on: 'second' });
  });

  it('should go to the initial state when no history present (explicit shallow history type)', () => {
    const machine = createMachine({
      initial: 'off',
      states: {
        off: {
          on: { POWER: { target: 'on.hist' } }
        },
        on: {
          initial: 'first',
          states: {
            first: {},
            second: {},
            hist: {
              type: 'history',
              history: 'shallow',
              target: 'first'
            }
          }
        }
      }
    });
    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'POWER' });

    expect(actorRef.getSnapshot().value).toEqual({ on: 'first' });
  });

  it('should go to the initial state when no history present (no explicit history type)', () => {
    const machine = createMachine({
      initial: 'off',
      states: {
        off: {
          on: { POWER: { target: 'on.hist' } }
        },
        on: {
          initial: 'first',
          states: {
            first: {},
            second: {},
            hist: {
              type: 'history',
              target: 'first'
            }
          }
        }
      }
    });
    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'POWER' });

    expect(actorRef.getSnapshot().value).toEqual({ on: 'first' });
  });

  it('should go to the most recently visited state by a transient transition', () => {
    const machine = createMachine({
      initial: 'idle',
      states: {
        idle: {
          id: 'idle',
          initial: 'absent',
          states: {
            absent: {
              on: {
                DEPLOY: { target: '#deploy' }
              }
            },
            present: {
              on: {
                DEPLOY: { target: '#deploy' },
                DESTROY: { target: '#destroy' }
              }
            },
            hist: {
              type: 'history',
              target: 'absent'
            }
          }
        },
        deploy: {
          id: 'deploy',
          on: {
            SUCCESS: { target: 'idle.present' },
            FAILURE: { target: 'idle.hist' }
          }
        },
        destroy: {
          id: 'destroy',
          always: { target: 'idle.absent' }
        }
      }
    });

    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'DEPLOY' });
    actorRef.send({ type: 'SUCCESS' });
    actorRef.send({ type: 'DESTROY' });
    actorRef.send({ type: 'DEPLOY' });
    actorRef.send({ type: 'FAILURE' });

    expect(actorRef.getSnapshot().value).toEqual({ idle: 'absent' });
  });

  it('should reenter persisted state during reentering transition targeting a history state', () => {
    const actual: string[] = [];

    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: {
            REENTER: {
              target: '#b_hist',
              reenter: true
            }
          },
          initial: 'a1',
          states: {
            a1: {
              on: {
                NEXT: { target: 'a2' }
              }
            },
            a2: {
              // TODO: investigate why enq(actual.push, 'a2 entered') throws
              entry: (_, enq) => enq(() => actual.push('a2 entered')),
              exit: (_, enq) => enq(() => actual.push('a2 exited'))
            },
            a3: {
              type: 'history',
              id: 'b_hist',
              target: 'a1'
            }
          }
        }
      }
    });

    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'NEXT' });

    actual.length = 0;
    actorRef.send({ type: 'REENTER' });

    expect(actual).toEqual(['a2 exited', 'a2 entered']);
  });

  it('should go to the configured default target when a history state is the initial state of the machine', () => {
    const machine = createMachine({
      initial: 'foo',
      states: {
        foo: {
          type: 'history',
          target: 'bar'
        },
        bar: {}
      }
    });

    const actorRef = createActor(machine).start();

    expect(actorRef.getSnapshot().value).toBe('bar');
  });

  it(`should go to the configured default target when a history state is the initial state of the transition's target`, () => {
    const machine = createMachine({
      initial: 'foo',
      states: {
        foo: {
          on: {
            NEXT: { target: 'bar' }
          }
        },
        bar: {
          initial: 'baz',
          states: {
            baz: {
              type: 'history',
              target: 'qwe'
            },
            qwe: {}
          }
        }
      }
    });

    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'NEXT' });

    expect(actorRef.getSnapshot().value).toEqual({
      bar: 'qwe'
    });
  });

  it('should enter a legal multi-target default for deep parallel history', () => {
    const machine = createMachine({
      initial: 'off',
      states: {
        off: { on: { POWER: { target: 'on.hist' } } },
        on: {
          type: 'parallel',
          states: {
            A: { initial: 'B', states: { B: {}, C: {} } },
            K: { initial: 'L', states: { L: {}, M: {} } },
            hist: {
              type: 'history',
              history: 'deep',
              target: ['A.C', 'K.M']
            }
          }
        }
      }
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'POWER' });

    expect(actorRef.getSnapshot().value).toEqual({
      on: { A: 'C', K: 'M' }
    });
  });

  it('should execute parent entry actions when a history default is used before its parent was visited', () => {
    const spy = vi.fn();

    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: { NEXT: { target: '#hist' } }
        },
        b: {
          // initial: {
          //   target: 'b1',
          //   actions: spy
          // },
          entry: (_, enq) => enq(spy),
          initial: 'b1',
          states: {
            b1: {},
            b2: {
              id: 'hist',
              type: 'history',
              target: 'b1'
            }
          }
        }
      }
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'NEXT' });

    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('should enter a deep parallel history default before its parent was visited', () => {
    const machine = createMachine({
      initial: 'off',
      states: {
        off: {
          on: { GO: { target: 'on.hist' } }
        },
        on: {
          type: 'parallel',
          states: {
            regA: { initial: 'a1', states: { a1: {}, a2: {} } },
            regB: { initial: 'b1', states: { b1: {}, b2: {} } },
            hist: {
              type: 'history',
              history: 'deep',
              target: ['regA.a1', 'regB.b1']
            }
          }
        }
      }
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'GO' });

    expect(actorRef.getSnapshot().value).toEqual({
      on: { regA: 'a1', regB: 'b1' }
    });
  });

  it('should enter a shallow parallel history default before its parent was visited', () => {
    const machine = createMachine({
      initial: 'off',
      states: {
        off: {
          on: { GO: { target: 'on.hist' } }
        },
        on: {
          type: 'parallel',
          states: {
            regA: { initial: 'a1', states: { a1: {}, a2: {} } },
            regB: { initial: 'b1', states: { b1: {}, b2: {} } },
            hist: {
              type: 'history',
              history: 'shallow',
              target: ['regA', 'regB']
            }
          }
        }
      }
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'GO' });

    expect(actorRef.getSnapshot().value).toEqual({
      on: { regA: 'a1', regB: 'b1' }
    });
  });

  // TODO: discuss - the workaround is that the entry action should be
  // on the b1 state node instead of the b state node
  it.skip('should not execute actions of the initial transition when a history state with a default target is targeted and its parent state was never visited yet', () => {
    const spy = vi.fn();
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: { NEXT: { target: '#hist' } }
        },
        b: {
          // initial: {
          //   target: 'b1',
          //   actions: spy
          // },
          entry: (_, enq) => enq(spy),
          initial: 'b1',
          states: {
            b1: {},
            b2: {
              id: 'hist',
              type: 'history',
              target: 'b3'
            },
            b3: {}
          }
        }
      }
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'NEXT' });

    expect(spy).not.toHaveBeenCalled();
  });

  it('should execute entry actions of a parent of the targeted history state when its parent state was never visited yet', () => {
    const spy = vi.fn();
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: { NEXT: { target: '#hist' } }
        },
        b: {
          entry: (args, enq) => {
            enq(spy);
          },
          initial: 'b1',
          states: {
            b1: {},
            b2: {
              id: 'hist',
              type: 'history',
              target: 'b3'
            },
            b3: {}
          }
        }
      }
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'NEXT' });

    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('should execute actions of the initial transition when it select a history state as the initial state of its parent', () => {
    const spy = vi.fn();
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: { NEXT: { target: 'b' } }
        },
        b: {
          // initial: {
          //   target: 'b1',
          //   actions: spy
          // },
          entry: (_, enq) => enq(spy),
          initial: 'b1',
          states: {
            b1: {
              id: 'hist',
              type: 'history',
              target: 'b2'
            },
            b2: {}
          }
        }
      }
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'NEXT' });

    expect(spy).toHaveBeenCalledTimes(1);
  });

  // TODO: discuss - the workaround is that the entry action should be
  // on the b1 state node instead of the b state node
  it.skip('should execute parent entry actions when recorded history is restored', () => {
    const spy = vi.fn();

    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: { NEXT: { target: '#hist' } }
        },
        b: {
          // initial: {
          //   target: 'b1',
          //   actions: spy
          // },
          entry: (_, enq) => enq(spy),
          initial: 'b1',
          states: {
            b1: {},
            b2: {
              id: 'hist',
              type: 'history',
              target: 'b1'
            }
          },
          on: {
            NEXT: { target: 'a' }
          }
        }
      }
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'NEXT' });
    spy.mockClear();

    actorRef.send({ type: 'NEXT' });
    actorRef.send({ type: 'NEXT' });

    expect(spy).toHaveBeenCalledTimes(0);
  });

  // TODO: discuss - the workaround is that the entry action should be
  // on the b1 state node instead of the b state node
  it.skip('should not execute actions of the initial transition when a history state with a default target is targeted and its parent state was already visited', () => {
    const spy = vi.fn();
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: { NEXT: { target: '#hist' } }
        },
        b: {
          // initial: {
          //   target: 'b1',
          //   actions: spy
          // },
          entry: (_, enq) => enq(spy),
          initial: 'b1',
          states: {
            b1: {},
            b2: {
              id: 'hist',
              type: 'history',
              target: 'b3'
            },
            b3: {}
          },
          on: {
            NEXT: { target: 'a' }
          }
        }
      }
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'NEXT' });
    spy.mockClear();

    actorRef.send({ type: 'NEXT' });
    actorRef.send({ type: 'NEXT' });

    expect(spy).not.toHaveBeenCalled();
  });

  it('should execute entry actions of a parent of the targeted history state when its parent state was already visited', () => {
    const spy = vi.fn();
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: { NEXT: { target: '#hist' } }
        },
        b: {
          entry: (args, enq) => {
            enq(spy);
          },
          initial: 'b1',
          states: {
            b1: {},
            b2: {
              id: 'hist',
              type: 'history',
              target: 'b3'
            },
            b3: {}
          },
          on: {
            NEXT: { target: 'a' }
          }
        }
      }
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'NEXT' });
    spy.mockClear();

    actorRef.send({ type: 'NEXT' });
    actorRef.send({ type: 'NEXT' });

    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('should invoke an actor when reentering the stored configuration through the history state', () => {
    const spy = vi.fn();

    const machine = createMachine({
      initial: 'running',
      states: {
        running: {
          on: {
            PING: {
              target: 'refresh'
            }
          },
          invoke: {
            src: createCallbackLogic(spy)
          }
        },
        refresh: {
          type: 'history',
          target: 'running'
        }
      }
    });
    const actorRef = createActor(machine).start();
    spy.mockClear();

    actorRef.send({ type: 'PING' });

    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('should not enter ancestors of the entered history state that lie outside of the transition domain when entering the default history configuration', () => {
    const machine = createMachine({
      initial: 'closed',
      states: {
        closed: {
          on: {
            'BUTTON.CLICK': { target: 'open.hist' }
          }
        },
        open: {
          on: {
            'BUTTON.CLICK': { target: 'closed' }
          },
          initial: 'first',
          states: {
            hist: { type: 'history', target: 'first' },
            first: {},
            second: {}
          }
        }
      }
    });

    const flushTracked = trackEntries(machine);

    const actorRef = createActor(machine).start();
    flushTracked();

    actorRef.send({ type: 'BUTTON.CLICK' });
    expect(flushTracked()).toEqual([
      'exit: closed',
      'enter: open',
      'enter: open.first'
    ]);
  });

  it('should not enter ancestors of the entered history state that lie outside of the transition domain when restoring the stored history configuration', () => {
    const machine = createMachine({
      initial: 'closed',
      states: {
        closed: {
          id: 'closed',
          on: {
            'BUTTON.CLICK': { target: 'open.hist' }
          }
        },
        open: {
          on: {
            'BUTTON.CLICK': { target: 'closed' }
          },
          initial: 'first',
          states: {
            hist: { type: 'history', target: 'first' },
            first: {
              on: {
                NEXT: { target: 'second' }
              }
            },
            second: {
              on: {
                CLOSE: { target: '#closed' }
              }
            }
          }
        }
      }
    });

    const flushTracked = trackEntries(machine);

    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'BUTTON.CLICK' });
    actorRef.send({ type: 'NEXT' });
    actorRef.send({ type: 'CLOSE' });

    flushTracked();

    actorRef.send({ type: 'BUTTON.CLICK' });
    expect(flushTracked()).toEqual([
      'exit: closed',
      'enter: open',
      'enter: open.second'
    ]);
  });
});

describe('deep history states', () => {
  it('should go to the shallow history', () => {
    const machine = createMachine({
      initial: 'on',
      states: {
        off: {
          on: {
            POWER: { target: 'on.history' }
          }
        },
        on: {
          initial: 'first',
          states: {
            first: {
              on: { SWITCH: { target: 'second' } }
            },
            second: {
              initial: 'A',
              states: {
                A: {
                  on: { INNER: { target: 'B' } }
                },
                B: {
                  initial: 'P',
                  states: {
                    P: {},
                    Q: {}
                  }
                }
              }
            },
            history: { history: 'shallow', target: 'first' }
          },
          on: {
            POWER: { target: 'off' }
          }
        }
      }
    });
    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'SWITCH' });
    actorRef.send({ type: 'INNER' });
    actorRef.send({ type: 'POWER' });
    actorRef.send({ type: 'POWER' });

    expect(actorRef.getSnapshot().value).toEqual({
      on: {
        second: 'A'
      }
    });
  });

  it('should go to the deep history (explicit)', () => {
    const machine = createMachine({
      initial: 'on',
      states: {
        off: {
          on: {
            POWER: { target: 'on.history' }
          }
        },
        on: {
          initial: 'first',
          states: {
            first: {
              on: { SWITCH: { target: 'second' } }
            },
            second: {
              initial: 'A',
              states: {
                A: {
                  on: { INNER: { target: 'B' } }
                },
                B: {
                  initial: 'P',
                  states: {
                    P: {},
                    Q: {}
                  }
                }
              }
            },
            history: { history: 'deep', target: 'first' }
          },
          on: {
            POWER: { target: 'off' }
          }
        }
      }
    });
    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'SWITCH' });
    actorRef.send({ type: 'INNER' });
    actorRef.send({ type: 'POWER' });
    actorRef.send({ type: 'POWER' });

    expect(actorRef.getSnapshot().value).toEqual({
      on: {
        second: {
          B: 'P'
        }
      }
    });
  });

  it('should go to the deepest history', () => {
    const machine = createMachine({
      initial: 'on',
      states: {
        off: {
          on: {
            POWER: { target: 'on.history' }
          }
        },
        on: {
          initial: 'first',
          states: {
            first: {
              on: { SWITCH: { target: 'second' } }
            },
            second: {
              initial: 'A',
              states: {
                A: {
                  on: { INNER: { target: 'B' } }
                },
                B: {
                  initial: 'P',
                  states: {
                    P: {
                      on: { INNER: { target: 'Q' } }
                    },
                    Q: {}
                  }
                }
              }
            },
            history: { history: 'deep', target: 'first' }
          },
          on: {
            POWER: { target: 'off' }
          }
        }
      }
    });
    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'SWITCH' });
    actorRef.send({ type: 'INNER' });
    actorRef.send({ type: 'INNER' });
    actorRef.send({ type: 'POWER' });
    actorRef.send({ type: 'POWER' });

    expect(actorRef.getSnapshot().value).toEqual({
      on: {
        second: {
          B: 'Q'
        }
      }
    });
  });
});

describe('parallel history states', () => {
  it('should ignore parallel state history', () => {
    const machine = createMachine({
      initial: 'off',
      states: {
        off: {
          on: {
            SWITCH: { target: 'on' },
            POWER: { target: 'on.hist' }
          }
        },
        on: {
          type: 'parallel',
          states: {
            A: {
              initial: 'B',
              states: {
                B: {
                  on: { INNER_A: { target: 'C' } }
                },
                C: {
                  initial: 'D',
                  states: {
                    D: {},
                    E: {}
                  }
                },
                hist: { history: true, target: 'B' }
              }
            },
            K: {
              initial: 'L',
              states: {
                L: {},
                M: {},
                hist: { history: true, target: 'L' },
                deepHistory: {
                  history: 'deep',
                  target: 'L'
                }
              }
            },
            hist: {
              history: true,
              target: ['A', 'K']
            }
          },
          on: {
            POWER: { target: 'off' }
          }
        }
      }
    });

    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'SWITCH' });
    actorRef.send({ type: 'INNER_A' });
    actorRef.send({ type: 'POWER' });
    actorRef.send({ type: 'POWER' });

    expect(actorRef.getSnapshot().value).toEqual({
      on: {
        A: 'B',
        K: 'L'
      }
    });
  });

  it('should remember first level state history', () => {
    const machine = createMachine({
      initial: 'off',
      states: {
        off: {
          on: {
            SWITCH: { target: 'on' },
            DEEP_POWER: { target: 'on.deepHistory' }
          }
        },
        on: {
          type: 'parallel',
          states: {
            A: {
              initial: 'B',
              states: {
                B: {
                  on: { INNER_A: { target: 'C' } }
                },
                C: {
                  initial: 'D',
                  states: {
                    D: {},
                    E: {}
                  }
                },
                hist: { history: true, target: 'B' },
                deepHistory: {
                  history: 'deep',
                  target: 'B'
                }
              }
            },
            K: {
              initial: 'L',
              states: {
                L: {},
                M: {},
                hist: { history: true, target: 'L' },
                deepHistory: {
                  history: 'deep',
                  target: 'L'
                }
              }
            },
            deepHistory: {
              history: 'deep',
              target: ['A.B', 'K.L']
            }
          },
          on: {
            POWER: { target: 'off' }
          }
        }
      }
    });

    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'SWITCH' });
    actorRef.send({ type: 'INNER_A' });
    actorRef.send({ type: 'POWER' });
    actorRef.send({ type: 'DEEP_POWER' });

    expect(actorRef.getSnapshot().value).toEqual({
      on: {
        A: {
          C: 'D'
        },
        K: 'L'
      }
    });
  });

  it('should re-enter each regions of parallel state correctly', () => {
    const machine = createMachine({
      initial: 'off',
      states: {
        off: {
          on: {
            SWITCH: { target: 'on' },
            DEEP_POWER: { target: 'on.deepHistory' }
          }
        },
        on: {
          type: 'parallel',
          states: {
            A: {
              initial: 'B',
              states: {
                B: {
                  on: { INNER_A: { target: 'C' } }
                },
                C: {
                  initial: 'D',
                  states: {
                    D: {
                      on: { INNER_A: { target: 'E' } }
                    },
                    E: {}
                  }
                },
                hist: { history: true, target: 'B' },
                deepHistory: {
                  history: 'deep',
                  target: 'B'
                }
              }
            },
            K: {
              initial: 'L',
              states: {
                L: {
                  on: { INNER_K: { target: 'M' } }
                },
                M: {
                  initial: 'N',
                  states: {
                    N: {
                      on: { INNER_K: { target: 'O' } }
                    },
                    O: {}
                  }
                },
                hist: { history: true, target: 'L' },
                deepHistory: {
                  history: 'deep',
                  target: 'L'
                }
              }
            },
            hist: {
              history: true,
              target: ['A', 'K']
            },
            shallowHistory: {
              history: 'shallow',
              target: ['A', 'K']
            },
            deepHistory: {
              history: 'deep',
              target: ['A.B', 'K.L']
            }
          },
          on: {
            POWER: { target: 'off' }
          }
        }
      }
    });
    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'SWITCH' });
    actorRef.send({ type: 'INNER_A' });
    actorRef.send({ type: 'INNER_A' });
    actorRef.send({ type: 'INNER_K' });
    actorRef.send({ type: 'INNER_K' });
    actorRef.send({ type: 'POWER' });
    actorRef.send({ type: 'DEEP_POWER' });

    expect(actorRef.getSnapshot().value).toEqual({
      on: {
        A: { C: 'E' },
        K: { M: 'O' }
      }
    });
  });

  it('should re-enter multiple history states', () => {
    const machine = createMachine({
      initial: 'off',
      states: {
        off: {
          on: {
            SWITCH: { target: 'on' },
            PARALLEL_HISTORY: {
              target: ['on.A.hist', 'on.K.hist']
            }
          }
        },
        on: {
          type: 'parallel',
          states: {
            A: {
              initial: 'B',
              states: {
                B: {
                  on: { INNER_A: { target: 'C' } }
                },
                C: {
                  initial: 'D',
                  states: {
                    D: {
                      on: { INNER_A: { target: 'E' } }
                    },
                    E: {}
                  }
                },
                hist: { history: true, target: 'B' },
                deepHistory: {
                  history: 'deep',
                  target: 'B'
                }
              }
            },
            K: {
              initial: 'L',
              states: {
                L: {
                  on: { INNER_K: { target: 'M' } }
                },
                M: {
                  initial: 'N',
                  states: {
                    N: {
                      on: { INNER_K: { target: 'O' } }
                    },
                    O: {}
                  }
                },
                hist: { history: true, target: 'L' },
                deepHistory: {
                  history: 'deep',
                  target: 'L'
                }
              }
            },
            hist: {
              history: true,
              target: ['A', 'K']
            },
            shallowHistory: {
              history: 'shallow',
              target: ['A', 'K']
            },
            deepHistory: {
              history: 'deep',
              target: ['A.B', 'K.L']
            }
          },
          on: {
            POWER: { target: 'off' }
          }
        }
      }
    });

    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'SWITCH' });
    actorRef.send({ type: 'INNER_A' });
    actorRef.send({ type: 'INNER_A' });
    actorRef.send({ type: 'INNER_K' });
    actorRef.send({ type: 'INNER_K' });
    actorRef.send({ type: 'POWER' });
    actorRef.send({ type: 'PARALLEL_HISTORY' });

    expect(actorRef.getSnapshot().value).toEqual({
      on: {
        A: { C: 'D' },
        K: { M: 'N' }
      }
    });
  });

  it('should re-enter a parallel with partial history', () => {
    const machine = createMachine({
      initial: 'off',
      states: {
        off: {
          on: {
            SWITCH: { target: 'on' },
            PARALLEL_SOME_HISTORY: {
              target: ['on.A.C', 'on.K.hist']
            }
          }
        },
        on: {
          type: 'parallel',
          states: {
            A: {
              initial: 'B',
              states: {
                B: {
                  on: { INNER_A: { target: 'C' } }
                },
                C: {
                  initial: 'D',
                  states: {
                    D: {
                      on: { INNER_A: { target: 'E' } }
                    },
                    E: {}
                  }
                },
                hist: { history: true, target: 'B' },
                deepHistory: {
                  history: 'deep',
                  target: 'B'
                }
              }
            },
            K: {
              initial: 'L',
              states: {
                L: {
                  on: { INNER_K: { target: 'M' } }
                },
                M: {
                  initial: 'N',
                  states: {
                    N: {
                      on: { INNER_K: { target: 'O' } }
                    },
                    O: {}
                  }
                },
                hist: { history: true, target: 'L' },
                deepHistory: {
                  history: 'deep',
                  target: 'L'
                }
              }
            },
            hist: {
              history: true,
              target: ['A', 'K']
            },
            shallowHistory: {
              history: 'shallow',
              target: ['A', 'K']
            },
            deepHistory: {
              history: 'deep',
              target: ['A.B', 'K.L']
            }
          },
          on: {
            POWER: { target: 'off' }
          }
        }
      }
    });

    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'SWITCH' });
    actorRef.send({ type: 'INNER_A' });
    actorRef.send({ type: 'INNER_A' });
    actorRef.send({ type: 'INNER_K' });
    actorRef.send({ type: 'INNER_K' });
    actorRef.send({ type: 'POWER' });
    actorRef.send({ type: 'PARALLEL_SOME_HISTORY' });

    expect(actorRef.getSnapshot().value).toEqual({
      on: {
        A: { C: 'D' },
        K: { M: 'N' }
      }
    });
  });

  it('should re-enter a parallel with full history', () => {
    const machine = createMachine({
      initial: 'off',
      states: {
        off: {
          on: {
            SWITCH: { target: 'on' },
            PARALLEL_DEEP_HISTORY: {
              target: ['on.A.deepHistory', 'on.K.deepHistory']
            }
          }
        },
        on: {
          type: 'parallel',
          states: {
            A: {
              initial: 'B',
              states: {
                B: {
                  on: { INNER_A: { target: 'C' } }
                },
                C: {
                  initial: 'D',
                  states: {
                    D: {
                      on: { INNER_A: { target: 'E' } }
                    },
                    E: {}
                  }
                },
                hist: { history: true, target: 'B' },
                deepHistory: {
                  history: 'deep',
                  target: 'B'
                }
              }
            },
            K: {
              initial: 'L',
              states: {
                L: {
                  on: { INNER_K: { target: 'M' } }
                },
                M: {
                  initial: 'N',
                  states: {
                    N: {
                      on: { INNER_K: { target: 'O' } }
                    },
                    O: {}
                  }
                },
                hist: { history: true, target: 'L' },
                deepHistory: {
                  history: 'deep',
                  target: 'L'
                }
              }
            },
            hist: {
              history: true,
              target: ['A', 'K']
            },
            shallowHistory: {
              history: 'shallow',
              target: ['A', 'K']
            },
            deepHistory: {
              history: 'deep',
              target: ['A.B', 'K.L']
            }
          },
          on: {
            POWER: { target: 'off' }
          }
        }
      }
    });

    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'SWITCH' });
    actorRef.send({ type: 'INNER_A' });
    actorRef.send({ type: 'INNER_A' });
    actorRef.send({ type: 'INNER_K' });
    actorRef.send({ type: 'INNER_K' });
    actorRef.send({ type: 'POWER' });
    actorRef.send({ type: 'PARALLEL_DEEP_HISTORY' });

    expect(actorRef.getSnapshot().value).toEqual({
      on: {
        A: { C: 'E' },
        K: { M: 'O' }
      }
    });
  });
});

describe('history targets inside the active configuration', () => {
  it('should keep a parallel region and its invoked actor active when the history default is that region', () => {
    const log: string[] = [];
    const machine = createMachine({
      type: 'parallel',
      on: { RESET: { target: '.hist' } },
      states: {
        a: {
          invoke: {
            src: createCallbackLogic(() => {
              log.push('start');
              return () => {
                log.push('stop');
              };
            })
          },
          initial: 'a1',
          states: {
            a1: { on: { NEXT: { target: 'a2' } } },
            a2: {}
          }
        },
        b: {
          initial: 'b1',
          states: {
            b1: { on: { NEXT: { target: 'b2' } } },
            b2: {}
          }
        },
        hist: { type: 'history', target: 'a' }
      }
    });
    const flushTracked = trackEntries(machine);
    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'NEXT' });
    flushTracked();
    actorRef.send({ type: 'RESET' });

    expect(actorRef.getSnapshot().value).toEqual({ a: 'a1', b: 'b2' });
    expect(flushTracked()).toEqual(['exit: a.a2', 'enter: a.a1']);
    expect(log).toEqual(['start']);
  });

  it('should not enter sibling regions of a nested parallel state that stays active', () => {
    const machine = createMachine({
      type: 'parallel',
      states: {
        a: {
          type: 'parallel',
          states: {
            a1: {
              initial: 'one',
              states: {
                one: { on: { NEXT: { target: 'two' } } },
                two: { on: { BACK: { target: '#hist' } } }
              }
            },
            a2: {}
          }
        },
        hist: { id: 'hist', type: 'history', target: 'a.a1.one' }
      }
    });
    const flushTracked = trackEntries(machine);
    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'NEXT' });
    flushTracked();
    actorRef.send({ type: 'BACK' });

    expect(flushTracked()).toEqual(['exit: a.a1.two', 'enter: a.a1.one']);
  });

  it('should only reenter the source when a reentering transition restores a history configuration inside it', () => {
    const machine = createMachine({
      initial: 'open',
      states: {
        closed: { on: { OPEN: { target: 'open.hist' } } },
        open: {
          on: { CLOSE: { target: 'closed' } },
          initial: 'form',
          states: {
            form: {
              initial: 'step',
              states: {
                step: {
                  on: { RESTORE: { target: '#hist', reenter: true } },
                  initial: 'one',
                  states: { one: {} }
                }
              }
            },
            hist: {
              id: 'hist',
              type: 'history',
              history: 'deep',
              target: 'form'
            }
          }
        }
      }
    });
    const flushTracked = trackEntries(machine);
    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'CLOSE' });
    actorRef.send({ type: 'OPEN' });
    flushTracked();
    actorRef.send({ type: 'RESTORE' });

    expect(flushTracked()).toEqual([
      'exit: open.form.step.one',
      'exit: open.form.step',
      'enter: open.form.step',
      'enter: open.form.step.one'
    ]);
  });

  it('should not enter a region that targets itself through history when another transition exits it', () => {
    const machine = createMachine({
      initial: 'on',
      states: {
        on: {
          type: 'parallel',
          states: {
            a: { on: { EVENT: { target: '#hist' } } },
            b: { on: { EVENT: { target: '#off' } } },
            hist: { id: 'hist', type: 'history', target: 'a' }
          }
        },
        off: { id: 'off' }
      }
    });
    const flushTracked = trackEntries(machine);
    const actorRef = createActor(machine).start();

    flushTracked();
    actorRef.send({ type: 'EVENT' });

    expect(actorRef.getSnapshot().value).toBe('off');
    expect(flushTracked()).toEqual([
      'exit: on.b',
      'exit: on.a',
      'exit: on',
      'enter: off'
    ]);
  });

  it('should not enter sibling regions when the history default is another history state', () => {
    const log: string[] = [];
    const machine = createMachine({
      type: 'parallel',
      on: { RESET: { target: '.hist' } },
      states: {
        a: {
          initial: 'a1',
          states: {
            a1: { on: { NEXT: { target: 'a2' } } },
            a2: {}
          }
        },
        b: {
          invoke: {
            src: createCallbackLogic(() => {
              log.push('start');
              return () => {
                log.push('stop');
              };
            })
          }
        },
        hist: { type: 'history', target: 'alias' },
        alias: { type: 'history', target: 'a' }
      }
    });
    const flushTracked = trackEntries(machine);
    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'NEXT' });
    flushTracked();
    actorRef.send({ type: 'RESET' });

    expect(actorRef.getSnapshot().value).toEqual({ a: 'a1', b: {} });
    expect(flushTracked()).toEqual(['exit: a.a2', 'enter: a.a1']);
    expect(log).toEqual(['start']);
  });

  it('should not make a history state active when another history state defaults to it', () => {
    const machine = createMachine({
      initial: 'off',
      states: {
        off: { on: { START: { target: 'on.hist' } } },
        on: {
          type: 'parallel',
          states: {
            a: { initial: 'a1', states: { a1: {}, a2: {} } },
            b: {},
            hist: { type: 'history', target: 'alias' },
            alias: { type: 'history', target: 'a.a2' }
          }
        }
      }
    });
    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'START' });

    expect(actorRef.getSnapshot().value).toEqual({ on: { a: 'a2', b: {} } });
  });
});

it('internal transition to a history state should enter default history state configuration if the containing state has never been exited yet', () => {
  const service = createActor(
    createMachine({
      initial: 'first',
      states: {
        first: {
          on: {
            NEXT: { target: 'second.other' }
          }
        },
        second: {
          initial: 'nested',
          states: {
            nested: {},
            other: {},
            hist: {
              history: true,
              target: 'nested'
            }
          },
          on: {
            NEXT: {
              target: '.hist'
            }
          }
        }
      }
    })
  ).start();

  service.send({ type: 'NEXT' });
  service.send({ type: 'NEXT' });

  expect(service.getSnapshot().value).toEqual({
    second: 'nested'
  });
});

describe('multistage history states', () => {
  it('should go to the most recently visited state', () => {
    const machine = createMachine({
      initial: 'running',
      states: {
        running: {
          initial: 'normal',
          states: {
            normal: {
              on: { SWITCH_TURBO: { target: 'turbo' } }
            },
            turbo: {
              on: { SWITCH_TURBO: { target: 'normal' } }
            },
            H: {
              history: true,
              target: 'normal'
            }
          },
          on: {
            POWER: { target: 'off' }
          }
        },
        starting: {
          on: { STARTED: { target: 'running.H' } }
        },
        off: {
          on: { POWER: { target: 'starting' } }
        }
      }
    });

    const actorRef = createActor(machine).start();

    actorRef.send({ type: 'SWITCH_TURBO' });
    actorRef.send({ type: 'POWER' });
    actorRef.send({ type: 'POWER' });
    actorRef.send({ type: 'STARTED' });

    expect(actorRef.getSnapshot().value).toEqual({
      running: 'turbo'
    });
  });
});

describe('revive history states', () => {
  const machine = createMachine({
    initial: 'on',
    states: {
      on: {
        initial: 'first',
        states: {
          first: {
            on: { SWITCH: { target: 'second' } }
          },
          second: {},
          hist: {
            type: 'history',
            target: 'first'
          }
        },
        on: {
          POWER: { target: 'off' }
        }
      },
      off: {
        on: { POWER: { target: 'on.hist' } }
      }
    }
  });

  const sourceRef = createActor(machine).start();

  sourceRef.send({ type: 'SWITCH' });
  sourceRef.send({ type: 'POWER' });

  const persistedSnapshot = JSON.parse(
    JSON.stringify(sourceRef.getPersistedSnapshot())
  );
  const snapshot = sourceRef.getSnapshot();

  sourceRef.stop();

  it('should restore from stringified snapshot', () => {
    expect(persistedSnapshot.value).toBe('off');

    const actorRef = restoreActor(machine, persistedSnapshot).start();
    actorRef.send({ type: 'POWER' });

    expect(actorRef.getSnapshot().value).toEqual({ on: 'second' });
  });

  it('should ignore unresolved ids as-is and log a warning', () => {
    const consoleSpy = vi.spyOn(console, 'warn');
    const fakeSnapshot = {
      ...persistedSnapshot,
      historyValue: { ['on.hist']: [{ id: 'nonexistent' }] }
    };
    expect(fakeSnapshot.value).toBe('off');

    const actorRef = restoreActor(machine, fakeSnapshot).start();
    actorRef.send({ type: 'POWER' });

    expect(consoleSpy).toHaveBeenCalledWith(
      'Could not resolve StateNode for id: nonexistent'
    );
    expect(actorRef.getSnapshot().value).toEqual({ on: 'first' });
    expect((actorRef.getPersistedSnapshot() as any).historyValue).toEqual({});
    consoleSpy.mockRestore();
  });

  it('should stringify a live snapshot with recorded history', () => {
    expect(JSON.parse(JSON.stringify(snapshot)).historyValue).toEqual({
      'on.hist': [{ id: 'on.second' }]
    });
    expect(snapshot.historyValue['on.hist'][0]).toBeInstanceOf(StateNode);
  });

  it('keeps a leading hash in a serialized state ID', () => {
    const model = createMachine({ initial: 'a', states: { a: { id: '#a' } } });
    const resolved = model.resolveState({
      value: 'a',
      historyValue: { hist: [{ id: '#a' }] }
    });
    expect(resolved.historyValue.hist[0]).toBe(model.states.a);
  });

  it('resolves serialized history before taking a history transition', () => {
    const restored = machine.resolveState(JSON.parse(JSON.stringify(snapshot)));
    expect(transition(machine, restored, { type: 'POWER' })[0].value).toEqual({
      on: 'second'
    });
  });

  it('should not re-resolve already-instantiated StateNode', () => {
    expect(snapshot.value).toBe('off');
    expect(snapshot.historyValue['on.hist'][0]).toBeInstanceOf(StateNode);

    const actorRef = restoreActor(machine, snapshot).start();
    actorRef.send({ type: 'POWER' });

    expect(actorRef.getSnapshot().value).toEqual({ on: 'second' });
  });

  it('should handle null, undefined, and primitive values', () => {
    [null, undefined, 42, 'foo', true, false].forEach((val) => {
      const fakeSnapshot = { ...persistedSnapshot, historyValue: val };
      expect(fakeSnapshot.value).toBe('off');

      const actorRef = restoreActor(machine, fakeSnapshot).start();
      actorRef.send({ type: 'POWER' });

      expect(actorRef.getSnapshot().value).toEqual({ on: 'first' });
      expect((actorRef.getPersistedSnapshot() as any).historyValue).toEqual({});
    });
  });
});
