import { describe, expect, it, vi } from 'vitest';
import {
  createActor,
  createAsyncLogic,
  createCallbackLogic,
  createMachine,
  getMicrosteps,
  machineFromJSON,
  machineToJSON,
  setup,
  types
} from '../src/index.ts';
import { restoreActor } from '../src/persist/index.ts';

function checkout(trace: string[] = []) {
  const record = (label: string) => (_: unknown, enq: any) => {
    enq(() => trace.push(label));
  };
  return createMachine({
    initial: 'begin',
    states: {
      begin: {
        type: 'fork',
        target: ['checkout.payment.card', 'checkout.stock.checking']
      },
      checkout: {
        type: 'parallel',
        exit: record('exit checkout'),
        on: { CANCEL: { target: 'cancelled' } },
        states: {
          payment: {
            initial: 'choosing',
            exit: record('exit payment'),
            states: {
              choosing: {},
              card: { on: { PAID: { target: 'paid' } } },
              paid: {
                exit: record('exit paid'),
                on: { REFUND: { target: 'card' } },
                always: { target: '#ready' }
              }
            }
          },
          stock: {
            initial: 'checking',
            exit: record('exit stock'),
            states: {
              checking: {
                exit: record('exit checking'),
                on: { RESERVED: { target: '#ready' } }
              }
            }
          },
          audit: {
            initial: 'idle',
            states: { idle: { on: { LOG: { target: 'logged' } } }, logged: {} }
          }
        }
      },
      ready: { id: 'ready', type: 'join', target: 'shipping' },
      shipping: { entry: record('enter shipping') },
      cancelled: { on: { RETRY: { target: 'begin' } } }
    }
  });
}

describe('fork states', () => {
  it('enters one state per region and other regions by default', () => {
    const actor = createActor(checkout()).start();
    expect(actor.getSnapshot().value).toEqual({
      checkout: { payment: 'card', stock: 'checking', audit: 'idle' }
    });
  });

  it.each([
    [undefined, 'must declare a `target` array'],
    ['a', 'must declare a `target` array'],
    [['a'], 'must declare a `target` array'],
    [['a', 'b'], 'target set is not a legal']
  ])('rejects target %j', (target, message) => {
    expect(() =>
      createMachine({
        initial: 'f',
        states: { f: { type: 'fork', target } as any, a: {}, b: {} }
      })
    ).toThrow(message);
  });

  it('rejects a fork that is a region', () => {
    expect(() =>
      createMachine({
        type: 'parallel',
        states: {
          f: { type: 'fork', target: ['#x', '#y'] },
          p: {
            type: 'parallel',
            states: { a: { id: 'x' }, b: { id: 'y' } }
          }
        }
      } as any)
    ).toThrow('cannot be a region of a parallel state');
  });

  it('rejects state behavior', () => {
    expect(() =>
      createMachine({
        initial: 'f',
        states: {
          f: { type: 'fork', target: ['p.a', 'p.b'], entry: () => {} } as any,
          p: { type: 'parallel', states: { a: {}, b: {} } }
        }
      })
    ).toThrow('Fork "f" cannot declare `entry`.');
  });
});

describe('join states', () => {
  it('keeps a ready source active and able to handle events', () => {
    const actor = createActor(checkout()).start();
    actor.send({ type: 'PAID' });
    expect(actor.getSnapshot().value).toEqual({
      checkout: { payment: 'paid', stock: 'checking', audit: 'idle' }
    });
    expect(actor.getSnapshot().can({ type: 'REFUND' })).toBe(true);
    actor.send({ type: 'REFUND' });
    actor.send({ type: 'RESERVED' });
    expect(actor.getSnapshot().value).toEqual({
      checkout: { payment: 'card', stock: 'ready', audit: 'idle' }
    });
    actor.send({ type: 'LOG' });
    actor.send({ type: 'PAID' });
    expect(actor.getSnapshot().value).toBe('shipping');
  });

  it('publishes only the target, after all exits', () => {
    const trace: string[] = [];
    const actor = createActor(checkout(trace)).start();
    actor.send({ type: 'PAID' });
    const values: unknown[] = [];
    actor.subscribe((s) => values.push(s.value));
    actor.send({ type: 'RESERVED' });
    expect(values).toEqual(['shipping']);
    expect(trace).toEqual([
      'exit checking',
      'exit paid',
      'exit stock',
      'exit payment',
      'exit checkout',
      'enter shipping'
    ]);
  });

  it('discards waiting when the parallel state is left', () => {
    const actor = createActor(checkout()).start();
    for (const type of ['RESERVED', 'CANCEL', 'RETRY'] as const) {
      actor.send({ type });
    }
    expect(actor.getSnapshot().value).toEqual({
      checkout: { payment: 'card', stock: 'checking', audit: 'idle' }
    });
  });

  it('restores a waiting snapshot', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const machine = checkout();
    for (const [first, second] of [
      ['PAID', 'RESERVED'],
      ['RESERVED', 'PAID']
    ] as const) {
      const actor = createActor(machine).start();
      actor.send({ type: first });
      const persisted = JSON.parse(
        JSON.stringify(actor.getPersistedSnapshot())
      );
      const restored = restoreActor(machine, persisted).start();
      expect(restored.getSnapshot().value).toEqual(actor.getSnapshot().value);
      restored.send({ type: second });
      expect(restored.getSnapshot().value).toBe('shipping');
    }
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
    for (const value of ['ready', { ready: {} }]) {
      const invalid = restoreActor(machine, {
        ...(createActor(machine).start().getPersistedSnapshot() as any),
        value
      });
      invalid.subscribe({ error: () => {} });
      invalid.start();
      expect((invalid.getSnapshot().error as Error)?.message).toContain(
        "references state 'ready' which does not exist"
      );
    }
  });

  it('runs actions and context updates of incoming transitions once', () => {
    const effect = vi.fn();
    const machine = createMachine({
      context: { a: 0, b: 0 },
      initial: 'p',
      states: {
        p: {
          type: 'parallel',
          states: {
            a: {
              initial: 'one',
              // The region itself is the source.
              always: {
                target: '#j',
                context: ({ context }) => ({ a: context.a + 1 })
              },
              exit: (_, enq) => enq(effect, 'a'),
              states: { one: {} }
            },
            b: {
              initial: 'one',
              states: {
                one: {
                  on: {
                    B: {
                      target: '#j',
                      context: ({ context }) => ({ b: context.b + 1 })
                    }
                  },
                  exit: (_, enq) => enq(effect, 'b')
                }
              }
            }
          }
        },
        j: { id: 'j', type: 'join', target: 'done' },
        done: {}
      }
    });
    const actor = createActor(machine).start();
    expect(effect).not.toHaveBeenCalled();
    actor.send({ type: 'B' });
    expect(actor.getSnapshot().value).toBe('done');
    expect(actor.getSnapshot().context).toEqual({ a: 1, b: 1 });
    expect(effect.mock.calls).toEqual([['b'], ['a']]);
  });

  it('waits for a condition that leads to the source state', () => {
    const machine = createMachine({
      context: { ok: false },
      initial: 'p',
      states: {
        p: {
          type: 'parallel',
          states: {
            a: {
              initial: 'one',
              states: {
                one: {
                  on: { OK: { context: { ok: true } } },
                  always: ({ context }) =>
                    context.ok ? { target: 'two' } : undefined
                },
                two: { always: { target: '#j' } }
              }
            },
            b: {
              initial: 'one',
              states: { one: { always: { target: '#j' } } }
            }
          }
        },
        j: { id: 'j', type: 'join', target: 'done' },
        done: {}
      }
    });
    const actor = createActor(machine).start();
    expect(actor.getSnapshot().value).toEqual({ p: { a: 'one', b: 'one' } });
    actor.send({ type: 'OK' });
    expect(actor.getSnapshot().value).toBe('done');
  });

  it('waits after a region completes, without completing the parallel state', () => {
    const machine = createMachine({
      initial: 'p',
      states: {
        p: {
          type: 'parallel',
          onDone: { target: 'wrong' },
          states: {
            a: {
              initial: 'one',
              states: {
                one: { on: { A: { target: 'end' } } },
                end: { type: 'final' }
              },
              onDone: { target: '#j' }
            },
            b: {
              initial: 'one',
              states: {
                one: { on: { B: { target: 'end' } } },
                end: { type: 'final' }
              },
              onDone: { target: '#j' }
            }
          }
        },
        j: { id: 'j', type: 'join', target: 'done' },
        done: {},
        wrong: {}
      }
    });
    const actor = createActor(machine).start();
    actor.send({ type: 'A' });
    expect(actor.getSnapshot().value).toEqual({ p: { a: 'j', b: 'one' } });
    actor.send({ type: 'B' });
    expect(actor.getSnapshot().value).toBe('done');
  });

  it('supports several joins and never splits regions between them', () => {
    const machine = createMachine({
      initial: 'p',
      states: {
        p: {
          type: 'parallel',
          states: {
            a: {
              initial: 'busy',
              states: {
                busy: {
                  on: {
                    BOTH: { target: 'either' },
                    FAIL: { target: '#failed' }
                  }
                },
                either: { always: [{ target: '#ok' }, { target: '#failed' }] }
              }
            },
            b: {
              initial: 'busy',
              states: {
                busy: {
                  on: {
                    BOTH: { target: 'either' },
                    FAIL: { target: '#failed' }
                  }
                },
                either: { always: [{ target: '#failed' }, { target: '#ok' }] }
              }
            }
          }
        },
        ok: { id: 'ok', type: 'join', target: 'yes' },
        failed: { id: 'failed', type: 'join', target: 'no' },
        yes: {},
        no: {}
      }
    } as any);
    const run = (type: 'BOTH' | 'FAIL') => {
      const actor = createActor(machine).start();
      actor.send({ type } as any);
      return actor.getSnapshot().value;
    };
    expect(run('BOTH')).toBe('yes');
    expect(run('FAIL')).toBe('no');
  });

  it('joins nested parallel states into an outer join, then a fork', () => {
    const leaf = (event: string, target: string) => ({
      initial: 'one',
      states: { one: { on: { [event]: { target } } } }
    });
    const machine = createMachine({
      initial: 'outer',
      states: {
        outer: {
          type: 'parallel',
          states: {
            left: {
              initial: 'inner',
              states: {
                inner: {
                  type: 'parallel',
                  states: { x: leaf('X', '#ij'), y: leaf('Y', '#ij') }
                },
                ij: { id: 'ij', type: 'join', target: '#oj' }
              }
            },
            right: leaf('R', '#oj')
          }
        },
        oj: { id: 'oj', type: 'join', target: 'again' },
        again: { type: 'fork', target: ['next.m.two', 'next.n.two'] },
        next: {
          type: 'parallel',
          states: {
            m: { initial: 'one', states: { one: {}, two: {} } },
            n: { initial: 'one', states: { one: {}, two: {} } }
          }
        }
      }
    } as any);
    const actor = createActor(machine).start();
    for (const type of ['X', 'Y']) actor.send({ type } as any);
    expect(actor.getSnapshot().value).toEqual({
      outer: { left: 'oj', right: 'one' }
    });
    actor.send({ type: 'R' } as any);
    expect(actor.getSnapshot().value).toEqual({ next: { m: 'two', n: 'two' } });
  });

  it('can loop back into the same parallel state', () => {
    const entered = vi.fn();
    const region = (event: string) => ({
      initial: 'one',
      states: { one: { on: { [event]: { target: '#j' } } } }
    });
    const machine = createMachine({
      initial: 'p',
      states: {
        p: {
          type: 'parallel',
          entry: (_: any, enq: any) => enq(entered),
          states: { a: region('A'), b: region('B') }
        },
        j: { id: 'j', type: 'join', target: 'p' }
      }
    } as any);
    const actor = createActor(machine).start();
    for (const type of ['A', 'B']) actor.send({ type } as any);
    expect(actor.getSnapshot().value).toEqual({ p: { a: 'one', b: 'one' } });
    expect(entered).toHaveBeenCalledTimes(2);
  });

  it('keeps region actors running until the join and restores deep history', () => {
    const stop = vi.fn();
    const machine = createMachine({
      initial: 'open',
      states: {
        open: {
          initial: 'p',
          on: { PAUSE: { target: 'paused' } },
          states: {
            hist: { type: 'history', history: 'deep', target: 'p' },
            p: {
              type: 'parallel',
              states: {
                a: {
                  initial: 'one',
                  invoke: { src: createCallbackLogic(() => stop) },
                  states: { one: { on: { A: { target: '#j' } } } }
                },
                b: {
                  initial: 'one',
                  states: { one: { on: { B: { target: '#j' } } } }
                }
              }
            },
            j: { id: 'j', type: 'join', target: 'done' },
            done: {}
          }
        },
        paused: { on: { RESUME: { target: 'open.hist' } } }
      }
    });
    const actor = createActor(machine).start();
    actor.send({ type: 'A' });
    expect(stop).not.toHaveBeenCalled();
    actor.send({ type: 'PAUSE' });
    actor.send({ type: 'RESUME' });
    expect(actor.getSnapshot().value).toEqual({
      open: { p: { a: 'j', b: 'one' } }
    });
    stop.mockClear();
    actor.send({ type: 'B' });
    expect(actor.getSnapshot().value).toEqual({ open: 'done' });
    expect(stop).toHaveBeenCalledOnce();
  });

  it('takes the join before raised events', () => {
    const machine = createMachine({
      initial: 'p',
      states: {
        p: {
          type: 'parallel',
          on: { CANCEL: { target: 'cancelled' } },
          states: {
            a: {
              initial: 'one',
              states: {
                one: {
                  on: { GO: { target: '#j' } },
                  exit: (_, enq) => enq.raise({ type: 'CANCEL' })
                }
              }
            },
            b: {
              initial: 'one',
              states: { one: { on: { GO: { target: '#j' } } } }
            }
          }
        },
        j: { id: 'j', type: 'join', target: 'done' },
        done: {},
        cancelled: {}
      }
    });
    const actor = createActor(machine).start();
    const steps = getMicrosteps(machine, actor.getSnapshot(), { type: 'GO' });
    expect(steps.map(([s]) => s.value).slice(0, 2)).toEqual([
      { p: { a: 'j', b: 'j' } },
      'done'
    ]);
    actor.send({ type: 'GO' });
    expect(actor.getSnapshot().value).toBe('done');
  });

  it('accepts a state chosen by a choice as a source', () => {
    const machine = createMachine({
      initial: 'p',
      states: {
        p: {
          type: 'parallel',
          states: {
            a: {
              initial: 'one',
              states: {
                one: { on: { A: { target: 'check' } } },
                check: { type: 'choice', choice: () => ({ target: 'ready' }) },
                ready: { always: { target: '#j' } }
              }
            },
            b: {
              initial: 'one',
              states: { one: { on: { B: { target: '#j' } } } }
            }
          }
        },
        j: { id: 'j', type: 'join', target: 'done' },
        done: {}
      }
    });
    const actor = createActor(machine).start();
    actor.send({ type: 'A' });
    expect(actor.getSnapshot().value).toEqual({ p: { a: 'ready', b: 'one' } });
    actor.send({ type: 'B' });
    expect(actor.getSnapshot().value).toBe('done');
  });

  it('round-trips through JSON', () => {
    const json = {
      context: { paid: false },
      initial: 'f',
      states: {
        f: { type: 'fork' as const, target: ['p.a.one', 'p.b.one'] },
        p: {
          type: 'parallel' as const,
          states: {
            a: {
              initial: 'one',
              states: {
                one: { on: { A: { target: '#j', context: { paid: true } } } }
              }
            },
            b: {
              initial: 'one',
              states: { one: { on: { B: { target: '#j' } } } }
            }
          }
        },
        j: { id: 'j', type: 'join' as const, target: 'done' },
        done: {}
      }
    };
    const machine = machineFromJSON(json as any);
    expect(machineToJSON(machine)).toMatchObject(json);
    const actor = createActor(machine).start();
    actor.send({ type: 'A' });
    actor.send({ type: 'B' });
    expect(actor.getSnapshot().value).toBe('done');
    expect(actor.getSnapshot().context).toEqual({ paid: true });
  });

  it('accepts JSON transitions with context, whose targets are always static', async () => {
    const json = {
      context: { paid: false, sent: false },
      initial: 'p',
      states: {
        p: {
          type: 'parallel',
          states: {
            a: {
              initial: 'one',
              states: {
                one: { always: { target: '#j', context: { paid: true } } }
              }
            },
            b: {
              initial: 'one',
              states: {
                one: {
                  invoke: {
                    src: 'send',
                    timeout: 1000,
                    onTimeout: { target: 'late' },
                    onDone: { target: '#j', context: { sent: true } }
                  }
                },
                late: {}
              }
            }
          }
        },
        j: { id: 'j', type: 'join', target: 'done' },
        done: {}
      }
    };
    const machine = machineFromJSON(json as any, {
      actors: { send: createAsyncLogic({ run: async () => 1 }) }
    });
    const actor = createActor(machine).start();
    expect(actor.getSnapshot().value).toEqual({ p: { a: 'one', b: 'one' } });
    expect(actor.getSnapshot().context).toEqual({ paid: false, sent: false });
    await vi.waitFor(() => expect(actor.getSnapshot().value).toBe('done'));
    expect(actor.getSnapshot().context).toEqual({ paid: true, sent: true });
  });

  const joinedBy = (a: object, b: object, extra: object = {}) =>
    createMachine({
      context: { approved: true },
      initial: 'p',
      states: {
        p: { type: 'parallel', states: { a, b, ...extra } },
        j: { id: 'j', type: 'join', target: 'done' },
        done: {}
      }
    } as any);

  it('restarts the regions when it targets deep history of its own regions', () => {
    const region = (event: string) => ({
      initial: 'one',
      states: { one: { on: { [event]: { target: '#j' } } } }
    });
    const machine = createMachine({
      options: { maxIterations: 20 },
      initial: 'p',
      states: {
        p: {
          type: 'parallel',
          states: {
            a: region('A'),
            b: region('B'),
            c: {
              initial: 'one',
              states: { one: { on: { C: { target: 'two' } } }, two: {} }
            },
            hist: {
              type: 'history',
              history: 'deep',
              target: ['a.one', 'b.one']
            }
          }
        },
        j: { id: 'j', type: 'join', target: 'p.hist' }
      }
    } as any);
    const actor = createActor(machine).start();
    for (const type of ['C', 'A', 'B']) actor.send({ type } as any);
    expect(actor.getSnapshot().status).toBe('active');
    expect(actor.getSnapshot().value).toEqual({
      p: { a: 'one', b: 'one', c: 'two' }
    });
  });

  it('keeps every source in place when a conflict cancels an arrival', () => {
    const machine = joinedBy(
      {
        initial: 'card',
        states: {
          card: { on: { PAID: { target: 'paid' } } },
          paid: {
            on: { REFUND: { target: 'card' } },
            always: { target: '#j' }
          }
        }
      },
      {
        initial: 'nested',
        always: { target: '#j' },
        states: {
          nested: {
            type: 'parallel',
            states: {
              x: {
                initial: 'one',
                states: {
                  one: {
                    on: { PAID: { target: 'two' } }
                  },
                  two: {
                    always: { target: 'three', context: { approved: false } }
                  },
                  three: {}
                }
              },
              y: { initial: 'idle', states: { idle: {} } }
            }
          }
        }
      }
    );
    const steps = getMicrosteps(
      machine,
      createActor(machine).start().getSnapshot(),
      { type: 'PAID' } as any
    );
    expect(steps.map(([snapshot]) => snapshot.value)).toEqual([
      { p: { a: 'paid', b: { nested: { x: 'two', y: 'idle' } } } },
      // `two` moves on first, and `paid` does not leave without its region.
      { p: { a: 'paid', b: { nested: { x: 'three', y: 'idle' } } } },
      { p: { a: 'j', b: 'j' } },
      'done'
    ]);
  });

  it('keeps a source in place when another region stops waiting', () => {
    const machine = joinedBy(
      {
        initial: 'paid',
        states: { paid: { always: { target: '#j' } } }
      },
      {
        initial: 'one',
        always: ({ value }: any) =>
          value.p.b === 'j' ? { target: '.other' } : undefined,
        states: { one: { on: { B: { target: '#j' } } }, other: {} }
      }
    );
    const actor = createActor(machine).start();
    actor.send({ type: 'B' } as any);
    expect(actor.getSnapshot().value).toEqual({ p: { a: 'paid', b: 'other' } });
  });

  it('runs functions that read a spawned reference with the real one', () => {
    const child = createMachine({ context: { count: 42 } });
    const read = (target: string) => (_: any, enq: any) => {
      const ref = enq.spawn(child);
      return { target, context: { count: ref.getSnapshot().context.count } };
    };
    const machine = joinedBy(
      {
        initial: 'one',
        states: {
          one: { always: read('two') },
          two: { on: { A: { target: '#j' } } }
        }
      },
      { initial: 'one', states: { one: { always: { target: '#j' } } } },
      { c: { initial: 'one', states: { one: {} } } }
    );
    const actor = createActor(machine).start();
    expect(actor.getSnapshot().value).toEqual({
      p: { a: 'two', b: 'one', c: 'one' }
    });
    expect((actor.getSnapshot().context as any).count).toBe(42);
  });

  it('takes the join before an eventless transition of the parallel state', () => {
    const child = createMachine({ context: { count: 42 } });
    const create = (always: any) =>
      createMachine({
        context: { paid: false },
        initial: 'p',
        states: {
          p: {
            type: 'parallel',
            always,
            states: {
              a: {
                initial: 'one',
                states: {
                  one: { always: { target: '#j', context: { paid: true } } }
                }
              },
              b: {
                initial: 'one',
                states: { one: { on: { B: { target: '#j' } } } }
              }
            }
          },
          j: { id: 'j', type: 'join', target: 'done' },
          done: {},
          elsewhere: {}
        }
      } as any);
    for (const always of [
      ({ context }: any) =>
        context.paid ? { target: 'elsewhere' } : undefined,
      ({ context }: any, enq: any) => {
        if (!context.paid) return;
        enq.spawn(child).getSnapshot().context.count;
        return { target: 'elsewhere' };
      }
    ]) {
      const actor = createActor(create(always)).start();
      actor.send({ type: 'B' } as any);
      expect(actor.getSnapshot().value).toBe('done');
    }
  });

  it('takes the join before eventless transitions inside the parallel state', () => {
    const always = ({ context }: any) =>
      context.arrived ? { target: '#left' } : undefined;
    const create = (exits: { a?: any; c?: any }) =>
      createMachine({
        context: { arrived: false },
        initial: 'p',
        states: {
          p: {
            type: 'parallel',
            states: {
              a: {
                initial: 'one',
                always: exits.a,
                states: {
                  one: { on: { GO: { target: 'two' } } },
                  two: {
                    always: { target: '#j', context: { arrived: true } }
                  }
                }
              },
              b: {
                initial: 'one',
                states: { one: { always: { target: '#j' } } }
              },
              c: {
                initial: 'idle',
                states: { idle: { always: exits.c } }
              }
            }
          },
          j: { id: 'j', type: 'join', target: 'joined' },
          joined: {},
          left: { id: 'left' }
        }
      } as any);

    // `a` waits at the join, and `c` does not take part in it.
    for (const exits of [{ a: always }, { c: always }]) {
      const actor = createActor(create(exits)).start();
      actor.send({ type: 'GO' } as any);
      expect(actor.getSnapshot().value).toBe('joined');
      expect(actor.getSnapshot().context).toEqual({ arrived: true });
    }
  });

  it('allows empty targets elsewhere in the machine', () => {
    const effect = vi.fn();
    const machine = joinedBy(
      {
        initial: 'one',
        states: {
          one: {
            on: { A: { target: 'two' } },
            always: ({ context }: any, enq: any) => {
              if (!context.approved) return;
              enq(effect);
              return { target: [], context: { approved: false } };
            }
          },
          two: { always: { target: '#j' } }
        }
      },
      { initial: 'one', states: { one: { on: { B: { target: '#j' } } } } }
    );
    const actor = createActor(machine).start();
    expect(actor.getSnapshot().status).toBe('active');
    expect(effect).toHaveBeenCalledOnce();
  });

  it('infers a region from a timed invocation', async () => {
    const region = (event: string) => ({
      initial: 'one',
      states: { one: { on: { [event]: { target: '#j' } } } }
    });
    const machine = createMachine({
      initial: 'p',
      states: {
        p: {
          type: 'parallel',
          states: {
            a: {
              initial: 'loading',
              states: {
                loading: {
                  invoke: {
                    src: createAsyncLogic({ run: async () => 1 }),
                    timeout: 1000,
                    onTimeout: { target: 'late' },
                    onDone: { target: '#j' }
                  }
                },
                late: {}
              }
            },
            b: region('B')
          }
        },
        j: { id: 'j', type: 'join', target: 'done' },
        done: {}
      }
    } as any);
    const actor = createActor(machine).start();
    await vi.waitFor(() =>
      expect(actor.getSnapshot().value).toEqual({ p: { a: 'j', b: 'one' } })
    );
    actor.send({ type: 'B' } as any);
    expect(actor.getSnapshot().value).toBe('done');
  });

  describe('validation', () => {
    const region = (config: object = { on: { GO: { target: '#j' } } }) => ({
      initial: 'one',
      states: { one: config }
    });
    const create = (regions: object, join: object = {}, extra: object = {}) =>
      createMachine({
        initial: 'p',
        states: {
          p: { type: 'parallel', states: regions },
          j: { id: 'j', type: 'join', target: 'done', ...join },
          done: {},
          ...extra
        }
      } as any);

    it.each<[string, () => unknown, string]>([
      [
        'one region',
        () => create({ a: region(), b: region({}) }),
        'at least two regions must lead to it'
      ],
      [
        'a source outside the parallel state',
        () =>
          create(
            { a: region(), b: region() },
            {},
            { other: { on: { GO: { target: 'j' } } } }
          ),
        '"other" is not in a region'
      ],
      [
        'a join with only one non-final source',
        () =>
          create({
            a: region(),
            b: region({ type: 'final', always: { target: '#j' } })
          }),
        'at least two regions must lead to it'
      ],
      [
        'a region with no child states',
        () => create({ a: region(), b: { on: { GO: { target: '#j' } } } }),
        'must have an `initial` state'
      ],
      [
        'a child state with the same key',
        () =>
          create({
            a: region(),
            b: {
              initial: 'one',
              states: { one: { on: { GO: { target: '#j' } } }, j: {} }
            }
          }),
        'already has a child state "j"'
      ],
      [
        'a region that leads to it only from a function',
        () =>
          create({
            a: region(),
            b: region({ on: { GO: () => ({ target: '#j' }) } })
          }),
        'A transition function cannot'
      ],
      [
        'several targets',
        () =>
          create({
            a: region({ on: { GO: { target: ['#j', '#x'] } } }),
            b: { initial: 'one', states: { one: { id: 'x' } } }
          }),
        'target set is not a legal'
      ],
      [
        'a target array',
        () => create({ a: region(), b: region() }, { target: ['done'] }),
        'must declare one `target` string'
      ],
      [
        'state behavior',
        () => create({ a: region(), b: region() }, { on: {} }),
        'Join "j" cannot declare `on`.'
      ],
      [
        'use as an initial state',
        () =>
          createMachine({
            initial: 'j',
            states: {
              p: { type: 'parallel', states: { a: region(), b: region() } },
              j: { id: 'j', type: 'join', target: 'done' },
              done: {}
            }
          } as any),
        'cannot use a join as its initial target'
      ]
    ])('rejects %s', (_, fn, message) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      expect(fn).toThrow(message);
      warn.mockRestore();
    });

    it.each([
      ['event', { on: { GO: () => ({ target: '#j' }) } }],
      [
        'choice',
        {
          initial: 'x',
          states: {
            x: { on: { GO: { target: 'y' } } },
            y: { type: 'choice', choice: () => ({ target: '#j' }) }
          }
        }
      ]
    ])('rejects a join returned from an %s function', (_, state) => {
      const machine = create({
        a: region(),
        b: { ...region(), states: { one: state, two: region().states.one } }
      });
      const actor = createActor(machine);
      const errors: any[] = [];
      actor.subscribe({ error: (error) => errors.push(error) });
      actor.start();
      actor.send({ type: 'GO' } as any);
      expect(errors[0].message).toContain('returned it as a target');
    });
  });
});

describe('fork and join types', () => {
  it('types the value of a waiting region and leaves out pass-through states', () => {
    const value = createActor(checkout()).getSnapshot().value;
    if (typeof value === 'object') {
      value.checkout.payment satisfies 'choosing' | 'card' | 'paid' | 'ready';
      const stock: 'ready' | 'checking' = value.checkout.stock;
      void stock;
      // @ts-expect-error `begin` is not a region state
      void (value.checkout.payment === 'begin');
    } else {
      value satisfies 'shipping' | 'cancelled';
    }
  });

  it('types a waiting region when the join is inside a parallel state', () => {
    const machine = createMachine({
      type: 'parallel',
      states: {
        p: {
          type: 'parallel',
          states: {
            a: {
              initial: 'one',
              states: { one: { on: { A: { target: '#j' } } } }
            },
            b: {
              initial: 'one',
              states: { one: { on: { B: { target: '#j' } } } }
            }
          }
        },
        j: { id: 'j', type: 'join', target: '#two' },
        q: { initial: 'one', states: { one: {}, two: { id: 'two' } } }
      }
    });
    const actor = createActor(machine).start();
    actor.send({ type: 'A' });
    const a: 'one' | 'j' = actor.getSnapshot().value.p.a;
    expect(a).toBe('j');
    // @ts-expect-error a join is not a region
    void actor.getSnapshot().value.j;
    // The comparison is a type error unless the value includes the join key.
    expect(actor.getSnapshot().value.p.a === 'j').toBe(true);
    actor.send({ type: 'B' });
    expect(actor.getSnapshot().value).toEqual({
      p: { a: 'one', b: 'one' },
      q: 'two'
    });
  });

  it('persists a region that waits at a join named `__proto__`', () => {
    const region = (event: string) => ({
      initial: 'one',
      states: { one: { on: { [event]: { target: '#j' } } } }
    });
    const machine = createMachine({
      initial: 'p',
      states: {
        p: { type: 'parallel', states: { a: region('A'), b: region('B') } },
        ['__proto__']: { id: 'j', type: 'join', target: 'done' },
        done: {}
      }
    } as any);
    const actor = createActor(machine).start();
    actor.send({ type: 'A' } as any);
    const restored = restoreActor(
      machine,
      actor.getPersistedSnapshot() as any
    ).start();
    restored.send({ type: 'B' } as any);
    expect(restored.getSnapshot().value).toBe('done');
  });

  it('rejects forks and joins at the machine root', () => {
    expect(() => {
      // @ts-expect-error a fork requires a parent state
      createMachine({ type: 'fork', target: ['a', 'b'] });
    }).toThrow("A machine cannot have `type: 'fork'`.");
    expect(() => {
      // @ts-expect-error a join requires a parent state
      createMachine({ type: 'join', target: 'a' });
    }).toThrow("A machine cannot have `type: 'join'`.");
  });

  it('rejects invalid configs', () => {
    const invalid = () => {
      createMachine({
        initial: 'a',
        // @ts-expect-error a fork needs at least two targets
        states: { a: {}, f: { type: 'fork', target: ['a'] } }
      });
      createMachine({
        initial: 'a',
        // @ts-expect-error a join cannot handle events
        states: {
          a: {},
          j: { type: 'join', target: 'a', on: { GO: { target: 'a' } } }
        }
      });
    };
    expect(invalid).toThrow();
  });

  it('works with setup()', () => {
    const machine = setup({}).createMachine({
      initial: 'f',
      states: {
        f: { type: 'fork', target: ['p.a.two', 'p.b.two'] },
        p: {
          type: 'parallel',
          states: {
            a: {
              initial: 'one',
              states: { one: {}, two: { always: { target: '#j' } } }
            },
            b: {
              initial: 'one',
              states: { one: {}, two: { always: { target: '#j' } } }
            }
          }
        },
        j: { id: 'j', type: 'join', target: 'done' },
        done: {}
      }
    });
    expect(createActor(machine).start().getSnapshot().value).toBe('done');
  });

  it('works with states declared in setup()', () => {
    const machine = setup({
      schemas: { context: types<{ id?: string }>() },
      states: {
        f: { type: 'fork' },
        p: {
          type: 'parallel',
          states: {
            a: { states: { one: {}, two: {} } },
            b: { states: { one: {}, two: {} } }
          }
        },
        j: { id: 'j', type: 'join' },
        done: { schemas: { context: types<{ id: string }>() } }
      }
    }).createMachine({
      context: { id: 'x' },
      initial: 'f',
      states: {
        f: { type: 'fork', target: ['p.a.two', 'p.b.two'] },
        p: {
          type: 'parallel',
          states: {
            a: {
              initial: 'one',
              states: { one: {}, two: { on: { A: { target: '#j' } } } }
            },
            b: {
              initial: 'one',
              states: { one: {}, two: { on: { B: { target: '#j' } } } }
            }
          }
        },
        j: { id: 'j', type: 'join', target: 'done' },
        done: {}
      }
    });
    const actor = createActor(machine).start();
    actor.send({ type: 'A' } as any);
    const { value } = actor.getSnapshot();
    expect(value).toEqual({ p: { a: 'j', b: 'two' } });
    if (typeof value === 'object') {
      value.p.a satisfies 'one' | 'two' | 'j';
    }
    actor.send({ type: 'B' } as any);
    expect(actor.getSnapshot().value).toBe('done');
  });
});
