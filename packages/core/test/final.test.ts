import { z } from 'zod';
import { assert } from 'vitest';
import {
  createMachine,
  createActor,
  createCallbackLogic,
  getNextTransitions,
  initialTransition,
  transition
} from '../src/index.ts';
import { trackEntries } from './utils.ts';
import { restoreActor } from '../src/persist/index.ts';

describe('final states', () => {
  it('a parallel state with atomic final regions completes only after every region is entered', () => {
    const machine = createMachine({
      context: { yEntered: false, log: '' },
      initial: 'p',
      on: {
        RY: ({ context }) => ({
          context: { ...context, log: `${context.log}|ry` }
        })
      },
      states: {
        p: {
          type: 'parallel',
          states: {
            x: { type: 'final' },
            y: {
              type: 'final',
              entry: ({ context }, enq) => {
                enq.raise({ type: 'RY' });
                return { context: { ...context, yEntered: true } };
              },
              output: ({ context }) => context.yEntered
            }
          },
          onDone: ({ context, event }) => ({
            context: {
              ...context,
              log: `${context.log}|done:${(event.output as { y: boolean }).y}`
            }
          })
        }
      }
    });

    expect(initialTransition(machine)[0].context).toEqual({
      yEntered: true,
      log: '|ry|done:true'
    });
  });
  it('status of a machine with a root state being final should be done', () => {
    const machine = createMachine({ type: 'final' });
    const actorRef = createActor(machine).start();

    expect(actorRef.getSnapshot().status).toBe('done');
  });
  it('output of a machine with a root state being final should receive its state ID', () => {
    const spy = vi.fn();
    const machine = createMachine({
      type: 'final',
      output: ({ event }) => {
        spy(event);
      }
    });
    createActor(machine, { input: 42 }).start();

    expect(spy.mock.calls).toMatchInlineSnapshot(`
      [
        [
          {
            "output": undefined,
            "stateId": "",
            "type": "xstate.done.state",
          },
        ],
      ]
    `);
  });
  it('should emit the done state event when all nested states are final', () => {
    const onDoneSpy = vi.fn();

    const machine = createMachine({
      id: 'm',
      initial: 'foo',
      states: {
        foo: {
          type: 'parallel',
          states: {
            first: {
              initial: 'a',
              states: {
                a: {
                  on: { NEXT_1: { target: 'b' } }
                },
                b: {
                  type: 'final'
                }
              }
            },
            second: {
              initial: 'a',
              states: {
                a: {
                  on: { NEXT_2: { target: 'b' } }
                },
                b: {
                  type: 'final'
                }
              }
            }
          },
          onDone: ({ event }, enq) => {
            enq(() => {
              onDoneSpy(event.type);
            });
            return {
              target: 'bar'
            };
          }
        },
        bar: {}
      }
    });

    const actor = createActor(machine).start();

    actor.send({
      type: 'NEXT_1'
    });
    actor.send({
      type: 'NEXT_2'
    });

    expect(actor.getSnapshot().value).toBe('bar');
    expect(onDoneSpy).toHaveBeenCalledWith('xstate.done.state');
  });

  it('should execute final child state actions first', () => {
    const actual: string[] = [];
    const machine = createMachine({
      initial: 'foo',
      states: {
        foo: {
          initial: 'bar',
          onDone: (_, enq) => {
            enq(() => actual.push('fooAction'));
          },
          states: {
            bar: {
              initial: 'baz',
              onDone: { target: 'barFinal' },
              states: {
                baz: {
                  type: 'final',
                  entry: (_, enq) => enq(() => actual.push('bazAction'))
                }
              }
            },
            barFinal: {
              type: 'final',
              entry: (_, enq) => enq(() => actual.push('barAction'))
            }
          }
        }
      }
    });

    createActor(machine).start();

    expect(actual).toEqual(['bazAction', 'barAction', 'fooAction']);
  });

  it('should call output expressions on nested final nodes', () => {
    const { resolve, promise } = Promise.withResolvers<void>();

    const machine = createMachine({
      schemas: {
        context: z.object({
          revealedSecret: z.string().optional()
        })
      },
      initial: 'secret',
      context: {
        revealedSecret: undefined
      },
      states: {
        secret: {
          initial: 'wait',
          states: {
            wait: {
              on: {
                REQUEST_SECRET: { target: 'reveal' }
              }
            },
            reveal: {
              type: 'final',
              output: () => ({
                secret: 'the secret'
              })
            }
          },
          onDone: ({ event }) => {
            return {
              target: 'success',
              context: {
                revealedSecret: (event.output as any).secret
              }
            };
          }
        },
        success: {
          type: 'final'
        }
      }
    });

    const service = createActor(machine);
    service.subscribe({
      complete: () => {
        expect(service.getSnapshot().context).toEqual({
          revealedSecret: 'the secret'
        });
        resolve();
      }
    });
    service.start();

    service.send({ type: 'REQUEST_SECRET' });

    return promise;
  });

  it("should only call data expression once when entering root's final state", () => {
    const spy = vi.fn();
    const machine = createMachine({
      schemas: {
        events: {
          FINISH: z.object({ value: z.number() })
        }
      },
      initial: 'start',
      states: {
        start: {
          on: {
            FINISH: { target: 'end' }
          }
        },
        end: {
          type: 'final'
        }
      },
      output: spy
    });

    const service = createActor(machine).start();
    service.send({ type: 'FINISH', value: 1 });
    expect(spy).toBeCalledTimes(1);
  });

  it('should use top-level final state output as machine output without root output', () => {
    const machine = createMachine({
      schemas: {
        events: {
          FINISH: z.object({ value: z.number() })
        }
      },
      initial: 'start',
      states: {
        start: {
          on: {
            FINISH: { target: 'end' }
          }
        },
        end: {
          type: 'final',
          output: ({ event }) => event.value * 2
        }
      }
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'FINISH', value: 21 });

    expect(actorRef.getSnapshot().output).toBe(42);
  });

  it('should pass top-level final state output to root output mapper', () => {
    const machine = createMachine({
      initial: 'start',
      states: {
        start: {
          on: {
            FINISH: { target: 'end' }
          }
        },
        end: {
          type: 'final',
          output: 'final output'
        }
      },
      output: ({ output }) => `root: ${output}`
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'FINISH' });

    expect(actorRef.getSnapshot().output).toBe('root: final output');
  });

  it('should keep root output-only behavior unchanged', () => {
    const machine = createMachine({
      initial: 'start',
      states: {
        start: {
          on: {
            FINISH: { target: 'end' }
          }
        },
        end: {
          type: 'final'
        }
      },
      output: 'root output'
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'FINISH' });

    expect(actorRef.getSnapshot().output).toBe('root output');
  });

  it('should leave machine output undefined without final or root output', () => {
    const machine = createMachine({
      initial: 'start',
      states: {
        start: {
          on: {
            FINISH: { target: 'end' }
          }
        },
        end: {
          type: 'final'
        }
      }
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'FINISH' });

    expect(actorRef.getSnapshot().output).toBeUndefined();
  });

  it('should use the reached top-level final state output', () => {
    const machine = createMachine({
      initial: 'start',
      states: {
        start: {
          on: {
            PASS: { target: 'passed' },
            FAIL: { target: 'failed' }
          }
        },
        passed: {
          type: 'final',
          output: { status: 'passed' }
        },
        failed: {
          type: 'final',
          output: { status: 'failed' }
        }
      }
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'FAIL' });

    expect(actorRef.getSnapshot().output).toEqual({ status: 'failed' });
  });

  it('should populate top-level final state output through pure transition', () => {
    const machine = createMachine({
      initial: 'start',
      states: {
        start: {
          on: {
            FINISH: { target: 'end' }
          }
        },
        end: {
          type: 'final',
          output: 'done'
        }
      }
    });

    const [initialSnapshot] = initialTransition(machine, undefined);
    const [nextSnapshot] = transition(machine, initialSnapshot, {
      type: 'FINISH'
    });

    expect(nextSnapshot.output).toBe('done');
  });

  it('should populate top-level final state output through pure initialTransition', () => {
    const machine = createMachine({
      initial: 'end',
      states: {
        end: {
          type: 'final',
          output: 'done'
        }
      }
    });

    const [initialSnapshot] = initialTransition(machine, undefined);

    expect(initialSnapshot.output).toBe('done');
  });

  it('should persist and restore top-level final state output', () => {
    const machine = createMachine({
      initial: 'start',
      states: {
        start: {
          on: {
            FINISH: { target: 'end' }
          }
        },
        end: {
          type: 'final',
          output: 'persisted output'
        }
      }
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'FINISH' });
    const persistedSnapshot = actorRef.getPersistedSnapshot();

    expect(persistedSnapshot.output).toBe('persisted output');

    const restoredActorRef = restoreActor(machine, persistedSnapshot).start();

    expect(restoredActorRef.getSnapshot().output).toBe('persisted output');
  });

  it('should resolve top-level final state output once on completion', () => {
    const finalOutput = vi.fn(() => 'final output');

    const machine = createMachine({
      initial: 'start',
      states: {
        start: {
          on: {
            FINISH: { target: 'end' }
          }
        },
        end: {
          type: 'final',
          output: finalOutput
        }
      },
      output: ({ output }) => output
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'FINISH' });
    actorRef.getSnapshot();
    actorRef.getSnapshot();

    expect(finalOutput).toHaveBeenCalledTimes(1);
    expect(actorRef.getSnapshot().output).toBe('final output');
  });

  it('captures machine output before completion exits update context', () => {
    const machine = createMachine({
      context: { count: 0 },
      initial: 'working',
      output: ({ context }) => context.count,
      exit: ({ context }) => ({ context: { count: context.count + 100 } }),
      states: {
        working: {
          exit: ({ context }) => ({ context: { count: context.count + 1 } }),
          on: { FINISH: { target: 'done' } }
        },
        done: {
          type: 'final',
          exit: ({ context }) => ({ context: { count: context.count + 10 } })
        }
      }
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'FINISH' });

    expect(actorRef.getSnapshot()).toMatchObject({
      status: 'done',
      output: 1,
      context: { count: 111 }
    });
  });

  it('output mapper should receive self', () => {
    const machine = createMachine({
      schemas: {
        output: z.object({
          selfRef: z.any()
        })
      },
      initial: 'done',
      states: {
        done: {
          type: 'final'
        }
      },
      output: ({ self }) => ({ selfRef: self })
    });

    const actor = createActor(machine).start();
    expect(actor.getSnapshot().output!.selfRef.send).toBeDefined();
  });

  it('state output should be able to use context updated by the entry action of the reached final state', () => {
    const spy = vi.fn();
    const machine = createMachine({
      schemas: {
        context: z.object({
          count: z.number()
        })
      },
      context: {
        count: 0
      },
      initial: 'a',
      states: {
        a: {
          initial: 'a1',
          states: {
            a1: {
              on: {
                NEXT: { target: 'a2' }
              }
            },
            a2: {
              type: 'final',
              entry: () => ({
                context: {
                  count: 1
                }
              }),
              output: ({ context }) => context.count
            }
          },
          onDone: ({ event }, enq) => enq(spy, event.output)
        }
      }
    });
    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'NEXT' });

    expect(spy).toHaveBeenCalledWith(1);
  });

  it('should emit a done state event for a parallel state when its parallel children reach their final states', () => {
    const machine = createMachine({
      initial: 'first',
      states: {
        first: {
          type: 'parallel',
          states: {
            alpha: {
              type: 'parallel',
              states: {
                one: {
                  initial: 'start',
                  states: {
                    start: {
                      on: {
                        finish_one_alpha: { target: 'finish' }
                      }
                    },
                    finish: {
                      type: 'final'
                    }
                  }
                },
                two: {
                  initial: 'start',
                  states: {
                    start: {
                      on: {
                        finish_two_alpha: { target: 'finish' }
                      }
                    },
                    finish: {
                      type: 'final'
                    }
                  }
                }
              }
            },
            beta: {
              type: 'parallel',
              states: {
                third: {
                  initial: 'start',
                  states: {
                    start: {
                      on: {
                        finish_three_beta: { target: 'finish' }
                      }
                    },
                    finish: {
                      type: 'final'
                    }
                  }
                },
                fourth: {
                  initial: 'start',
                  states: {
                    start: {
                      on: {
                        finish_four_beta: { target: 'finish' }
                      }
                    },
                    finish: {
                      type: 'final'
                    }
                  }
                }
              }
            }
          },
          onDone: { target: 'done' }
        },
        done: {
          type: 'final'
        }
      }
    });

    const actorRef = createActor(machine).start();

    actorRef.send({
      type: 'finish_one_alpha'
    });
    actorRef.send({
      type: 'finish_two_alpha'
    });
    actorRef.send({
      type: 'finish_three_beta'
    });
    actorRef.send({
      type: 'finish_four_beta'
    });

    expect(actorRef.getSnapshot().status).toBe('done');
  });

  it('should emit a done state event for a parallel state when its compound child reaches its final state when the other parallel child region is already in its final state', () => {
    const machine = createMachine({
      initial: 'first',
      states: {
        first: {
          type: 'parallel',
          states: {
            alpha: {
              type: 'parallel',
              states: {
                one: {
                  initial: 'start',
                  states: {
                    start: {
                      on: {
                        finish_one_alpha: { target: 'finish' }
                      }
                    },
                    finish: {
                      type: 'final'
                    }
                  }
                },
                two: {
                  initial: 'start',
                  states: {
                    start: {
                      on: {
                        finish_two_alpha: { target: 'finish' }
                      }
                    },
                    finish: {
                      type: 'final'
                    }
                  }
                }
              }
            },
            beta: {
              initial: 'three',
              states: {
                three: {
                  on: {
                    finish_beta: { target: 'finish' }
                  }
                },
                finish: {
                  type: 'final'
                }
              }
            }
          },
          onDone: { target: 'done' }
        },
        done: {
          type: 'final'
        }
      }
    });

    const actorRef = createActor(machine).start();

    // reach final state of a parallel state
    actorRef.send({
      type: 'finish_one_alpha'
    });
    actorRef.send({
      type: 'finish_two_alpha'
    });

    // reach final state of a compound state
    actorRef.send({
      type: 'finish_beta'
    });

    expect(actorRef.getSnapshot().status).toBe('done');
  });

  it('should emit a done state event for a parallel state when its parallel child reaches its final state when the other compound child region is already in its final state', () => {
    const machine = createMachine({
      initial: 'first',
      states: {
        first: {
          type: 'parallel',
          states: {
            alpha: {
              type: 'parallel',
              states: {
                one: {
                  initial: 'start',
                  states: {
                    start: {
                      on: {
                        finish_one_alpha: { target: 'finish' }
                      }
                    },
                    finish: {
                      type: 'final'
                    }
                  }
                },
                two: {
                  initial: 'start',
                  states: {
                    start: {
                      on: {
                        finish_two_alpha: { target: 'finish' }
                      }
                    },
                    finish: {
                      type: 'final'
                    }
                  }
                }
              }
            },
            beta: {
              initial: 'three',
              states: {
                three: {
                  on: {
                    finish_beta: { target: 'finish' }
                  }
                },
                finish: {
                  type: 'final'
                }
              }
            }
          },
          onDone: { target: 'done' }
        },
        done: {
          type: 'final'
        }
      }
    });

    const actorRef = createActor(machine).start();

    // reach final state of a compound state
    actorRef.send({
      type: 'finish_beta'
    });

    // reach final state of a parallel state
    actorRef.send({
      type: 'finish_one_alpha'
    });
    actorRef.send({
      type: 'finish_two_alpha'
    });

    expect(actorRef.getSnapshot().status).toBe('done');
  });

  it('should reach a final state when a parallel state reaches its final state and transitions to a top-level final state in response to that', () => {
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          type: 'parallel',
          onDone: { target: 'b' },
          states: {
            a1: {
              type: 'parallel',
              states: {
                a1a: { type: 'final' },
                a1b: { type: 'final' }
              }
            },
            a2: {
              initial: 'a2a',
              states: { a2a: { type: 'final' } }
            }
          }
        },
        b: {
          type: 'final'
        }
      }
    });

    const actorRef = createActor(machine).start();

    expect(actorRef.getSnapshot().status).toEqual('done');
  });

  it('should reach a final state when a parallel state nested in a parallel state reaches its final state and transitions to a top-level final state in response to that', () => {
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          type: 'parallel',
          onDone: { target: 'b' },
          states: {
            a1: {
              type: 'parallel',
              states: {
                a1a: { type: 'final' },
                a1b: { type: 'final' }
              }
            },
            a2: {
              initial: 'a2a',
              states: { a2a: { type: 'final' } }
            }
          }
        },
        b: {
          type: 'final'
        }
      }
    });

    const actorRef = createActor(machine).start();

    expect(actorRef.getSnapshot().status).toEqual('done');
  });

  it('completes a parallel state after every direct final child enters', () => {
    const order: string[] = [];
    const onDone = vi.fn();
    const machine = createMachine({
      initial: 'running',
      context: { first: 0, second: 0 },
      states: {
        running: {
          type: 'parallel',
          states: {
            first: {
              type: 'final',
              entry: ({ context }) => ({
                context: { first: context.first + 1 }
              }),
              output: ({ context }) => context.first
            },
            second: {
              type: 'final',
              entry: ({ context }, enq) => {
                enq.raise({ type: 'SECOND_ENTERED' });
                return { context: { second: context.second + 1 } };
              },
              output: ({ context }) => context.second
            }
          },
          on: {
            SECOND_ENTERED: (_, enq) => {
              enq(() => order.push('second entered'));
            }
          },
          onDone: ({ event }, enq) => {
            enq(() => {
              order.push('parallel done');
              onDone(event.output);
            });
            return { target: 'finished' };
          }
        },
        finished: { type: 'final' }
      }
    });

    const actor = createActor(machine).start();

    expect(actor.getSnapshot().status).toBe('done');
    expect(order).toEqual(['second entered', 'parallel done']);
    expect(onDone).toHaveBeenCalledExactlyOnceWith({ first: 1, second: 1 });
  });

  it('includes later direct final entries in the output of a parallel root', () => {
    const machine = createMachine({
      type: 'parallel',
      context: { ready: false },
      output: ({ event }) => event.output,
      states: {
        compound: {
          initial: 'complete',
          states: {
            complete: { type: 'final', output: 'nested output' }
          }
        },
        direct: {
          type: 'final',
          entry: () => ({ context: { ready: true } }),
          output: ({ context }) => context.ready
        }
      }
    });

    const actor = createActor(machine).start();

    expect(actor.getSnapshot()).toMatchObject({
      status: 'done',
      output: { compound: 'nested output', direct: true }
    });
  });

  it('root output should be called with a "xstate.done.state.*" event of the parallel root when a direct final child of that parallel root is reached', () => {
    const spy = vi.fn();
    const machine = createMachine({
      type: 'parallel',
      states: {
        a: {
          type: 'final'
        }
      },
      output: ({ event }) => {
        spy(event);
      }
    });

    createActor(machine).start();

    expect(spy.mock.calls).toMatchInlineSnapshot(`
      [
        [
          {
            "output": {
              "a": undefined,
            },
            "stateId": "",
            "type": "xstate.done.state",
          },
        ],
      ]
    `);
  });

  it('root output should be called with a "xstate.done.state.*" event of the parallel root when a final child of its compound child is reached', () => {
    const spy = vi.fn();
    const machine = createMachine({
      type: 'parallel',
      states: {
        a: {
          initial: 'b',
          states: {
            b: {
              type: 'final'
            }
          }
        }
      },
      output: ({ event }) => {
        spy(event);
      }
    });

    createActor(machine).start();

    expect(spy.mock.calls).toMatchInlineSnapshot(`
      [
        [
          {
            "output": {
              "a": undefined,
            },
            "stateId": "",
            "type": "xstate.done.state",
          },
        ],
      ]
    `);
  });

  it('root output should be called with a "xstate.done.state.*" event of the parallel root when a final descendant is reached 2 parallel levels deep', () => {
    const spy = vi.fn();
    const machine = createMachine({
      type: 'parallel',
      states: {
        a: {
          type: 'parallel',
          states: {
            b: {
              initial: 'c',
              states: {
                c: {
                  type: 'final'
                }
              }
            }
          }
        }
      },
      output: ({ event }) => {
        spy(event);
      }
    });

    createActor(machine).start();

    expect(spy.mock.calls).toMatchInlineSnapshot(`
      [
        [
          {
            "output": {
              "a": {
                "b": undefined,
              },
            },
            "stateId": "",
            "type": "xstate.done.state",
          },
        ],
      ]
    `);
  });

  it('onDone of an outer parallel state should be called with its own "xstate.done.state.*" event when its direct parallel child completes', () => {
    const spy = vi.fn();
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          type: 'parallel',
          states: {
            b: {
              type: 'parallel',
              states: {
                c: {
                  initial: 'd',
                  states: {
                    d: {
                      type: 'final'
                    }
                  }
                }
              }
            }
          },
          onDone: ({ event }, enq) => enq(spy, event)
        }
      }
    });
    createActor(machine).start();

    expect(spy.mock.calls).toMatchInlineSnapshot(`
      [
        [
          {
            "output": {
              "b": {
                "c": undefined,
              },
            },
            "stateId": "a",
            "type": "xstate.done.state",
          },
        ],
      ]
    `);
  });

  it('onDone should not be called when the machine reaches its final state', () => {
    const spy = vi.fn();
    const machine = createMachine({
      type: 'parallel',
      states: {
        a: {
          type: 'parallel',
          states: {
            b: {
              initial: 'c',
              states: {
                c: {
                  type: 'final'
                }
              },
              onDone: (_, enq) => enq(spy)
            }
          },
          onDone: (_, enq) => enq(spy)
        }
      },
      onDone: (_, enq) => enq(spy)
    });
    createActor(machine).start();

    expect(spy).not.toHaveBeenCalled();
  });

  it('machine should not complete when a parallel child of a compound state completes', () => {
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          type: 'parallel',
          states: {
            b: {
              initial: 'c',
              states: {
                c: {
                  type: 'final'
                }
              }
            }
          }
        }
      }
    });

    const actorRef = createActor(machine).start();

    expect(actorRef.getSnapshot().status).toBe('active');
  });

  it('root output should only be called once when multiple parallel regions complete at once', () => {
    const spy = vi.fn();

    const machine = createMachine({
      type: 'parallel',
      states: {
        a: {
          type: 'final'
        },
        b: {
          type: 'final'
        }
      },
      output: spy
    });

    createActor(machine).start();

    expect(spy).toBeCalledTimes(1);
  });

  it('should require root output to produce output for a parallel root', () => {
    const withoutRootOutput = createMachine({
      type: 'parallel',
      states: {
        a: {
          type: 'final',
          output: 'a output'
        },
        b: {
          type: 'final',
          output: 'b output'
        }
      }
    });

    expect(
      createActor(withoutRootOutput).start().getSnapshot().output
    ).toBeUndefined();

    const withRootOutput = createMachine({
      type: 'parallel',
      states: {
        a: {
          type: 'final',
          output: 'a output'
        },
        b: {
          type: 'final',
          output: 'b output'
        }
      },
      output: ({ output }) => output
    });

    expect(createActor(withRootOutput).start().getSnapshot().output).toEqual({
      a: 'a output',
      b: 'b output'
    });
  });

  it('onDone of a parallel state should only be called once when multiple parallel regions complete at once', () => {
    const spy = vi.fn();

    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          type: 'parallel',
          states: {
            b: {
              type: 'final'
            },
            c: {
              type: 'final'
            }
          },
          onDone: (_, enq) => enq(spy)
        }
      }
    });

    createActor(machine).start();

    expect(spy).toBeCalledTimes(1);
  });

  it('should call exit actions in reversed document order when the machines reaches its final state', () => {
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: {
            EV: { target: 'b' }
          }
        },
        b: {
          type: 'final'
        }
      }
    });

    const flushTracked = trackEntries(machine);

    const actorRef = createActor(machine).start();
    flushTracked();

    // it's important to send an event here that results in a transition that computes new `state.nodes`
    // and that could impact the order in which exit actions are called
    actorRef.send({ type: 'EV' });

    expect(flushTracked()).toEqual([
      // result of the transition
      'exit: a',
      'enter: b',
      // result of reaching final states
      'exit: b',
      'exit: __root__'
    ]);
  });

  it('should call exit actions of parallel states in reversed document order when the machines reaches its final state after earlier region transition', () => {
    const machine = createMachine({
      type: 'parallel',
      states: {
        a: {
          initial: 'child_a1',
          states: {
            child_a1: {
              on: {
                EV2: { target: 'child_a2' }
              }
            },
            child_a2: {
              type: 'final'
            }
          }
        },
        b: {
          initial: 'child_b1',
          states: {
            child_b1: {
              on: {
                EV1: { target: 'child_b2' }
              }
            },
            child_b2: {
              type: 'final'
            }
          }
        }
      }
    });

    const flushTracked = trackEntries(machine);

    const actorRef = createActor(machine).start();

    // it's important to send an event here that results in a transition as that computes new `state.nodes`
    // and that could impact the order in which exit actions are called
    actorRef.send({ type: 'EV1' });
    flushTracked();
    actorRef.send({ type: 'EV2' });

    expect(flushTracked()).toEqual([
      // result of the transition
      'exit: a.child_a1',
      'enter: a.child_a2',
      // result of reaching final states
      'exit: b.child_b2',
      'exit: b',
      'exit: a.child_a2',
      'exit: a',
      'exit: __root__'
    ]);
  });

  it('should call exit actions of parallel states in reversed document order when the machines reaches its final state after later region transition', () => {
    const machine = createMachine({
      type: 'parallel',
      states: {
        a: {
          initial: 'child_a1',
          states: {
            child_a1: {
              on: {
                EV2: { target: 'child_a2' }
              }
            },
            child_a2: {
              type: 'final'
            }
          }
        },
        b: {
          initial: 'child_b1',
          states: {
            child_b1: {
              on: {
                EV1: { target: 'child_b2' }
              }
            },
            child_b2: {
              type: 'final'
            }
          }
        }
      }
    });

    const flushTracked = trackEntries(machine);

    const actorRef = createActor(machine).start();
    // it's important to send an event here that results in a transition as that computes new `state.nodes`
    // and that could impact the order in which exit actions are called
    actorRef.send({ type: 'EV1' });
    flushTracked();
    actorRef.send({ type: 'EV2' });

    expect(flushTracked()).toEqual([
      // result of the transition
      'exit: a.child_a1',
      'enter: a.child_a2',
      // result of reaching final states
      'exit: b.child_b2',
      'exit: b',
      'exit: a.child_a2',
      'exit: a',
      'exit: __root__'
    ]);
  });

  it('should call exit actions of parallel states in reversed document order when the machines reaches its final state after multiple regions transition', () => {
    const machine = createMachine({
      type: 'parallel',
      states: {
        a: {
          initial: 'child_a1',
          states: {
            child_a1: {
              on: {
                EV: { target: 'child_a2' }
              }
            },
            child_a2: {
              type: 'final'
            }
          }
        },
        b: {
          initial: 'child_b1',
          states: {
            child_b1: {
              on: {
                EV: { target: 'child_b2' }
              }
            },
            child_b2: {
              type: 'final'
            }
          }
        }
      }
    });

    const flushTracked = trackEntries(machine);

    const actorRef = createActor(machine).start();
    flushTracked();
    // it's important to send an event here that results in a transition as that computes new `state.nodes`
    // and that could impact the order in which exit actions are called
    actorRef.send({ type: 'EV' });

    expect(flushTracked()).toEqual([
      // result of the transition
      'exit: b.child_b1',
      'exit: a.child_a1',
      'enter: a.child_a2',
      'enter: b.child_b2',
      // result of reaching final states
      'exit: b.child_b2',
      'exit: b',
      'exit: a.child_a2',
      'exit: a',
      'exit: __root__'
    ]);
  });

  it('should not complete a parallel root immediately when only some of its regions are in their final states (final state reached in a compound region)', () => {
    const machine = createMachine({
      type: 'parallel',
      states: {
        A: {
          initial: 'A1',
          states: {
            A1: {
              type: 'final'
            }
          }
        },
        B: {
          initial: 'B1',
          states: {
            B1: {},
            B2: {
              type: 'final'
            }
          }
        }
      }
    });

    const actorRef = createActor(machine).start();

    expect(actorRef.getSnapshot().status).toBe('active');
  });

  it('should not complete a parallel root immediately when only some of its regions are in their final states (a direct final child state reached)', () => {
    const machine = createMachine({
      type: 'parallel',
      states: {
        A: {
          type: 'final'
        },
        B: {
          initial: 'B1',
          states: {
            B1: {},
            B2: {
              type: 'final'
            }
          }
        }
      }
    });

    const actorRef = createActor(machine).start();

    expect(actorRef.getSnapshot().status).toBe('active');
  });

  it('should not resolve output of a final state if its parent is a parallel state', () => {
    const spy = vi.fn();

    const machine = createMachine({
      initial: 'A',
      states: {
        A: {
          type: 'parallel',
          states: {
            B: {
              type: 'final',
              output: spy
            },
            C: {
              initial: 'C1',
              states: {
                C1: {}
              }
            }
          }
        }
      }
    });

    createActor(machine).start();

    expect(spy).not.toHaveBeenCalled();
  });

  it('should only call exit actions once when a child machine reaches its final state and sends an event to its parent that ends up stopping that child', () => {
    const spy = vi.fn();

    const child = createMachine({
      initial: 'start',
      exit: (_, enq) => enq(spy),
      states: {
        start: {
          on: {
            CANCEL: { target: 'canceled' }
          }
        },
        canceled: {
          type: 'final',
          entry: ({ parent }, enq) =>
            enq.sendTo(parent, { type: 'CHILD_CANCELED' })
        }
      }
    });
    const parent = createMachine({
      initial: 'start',
      states: {
        start: {
          invoke: {
            id: 'child',
            src: child,
            onDone: { target: 'completed' }
          },
          on: {
            CHILD_CANCELED: { target: 'canceled' }
          }
        },
        canceled: {},
        completed: {}
      }
    });

    const actorRef = createActor(parent).start();

    const invokedChild = actorRef.getSnapshot().children.child;
    assert.isDefined(invokedChild);
    invokedChild.send({
      type: 'CANCEL'
    });

    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('should deliver final outgoing events (from final entry action) to the parent before delivering the `xstate.done.actor.*` event', () => {
    const child = createMachine({
      initial: 'start',
      states: {
        start: {
          on: {
            CANCEL: { target: 'canceled' }
          }
        },
        canceled: {
          type: 'final',
          entry: ({ parent }, enq) =>
            enq.sendTo(parent, { type: 'CHILD_CANCELED' })
        }
      }
    });
    const parent = createMachine({
      initial: 'start',
      states: {
        start: {
          invoke: {
            id: 'child',
            src: child,
            onDone: { target: 'completed' }
          },
          on: {
            CHILD_CANCELED: { target: 'canceled' }
          }
        },
        canceled: {},
        completed: {}
      }
    });

    const actorRef = createActor(parent).start();

    const invokedChild = actorRef.getSnapshot().children.child;
    assert.isDefined(invokedChild);
    invokedChild.send({
      type: 'CANCEL'
    });

    // if `xstate.done.actor.*` would be delivered first the value would be `completed`
    expect(actorRef.getSnapshot().value).toBe('canceled');
  });

  it('should deliver final outgoing events (from root exit action) to the parent before delivering the `xstate.done.actor.*` event', () => {
    const child = createMachine({
      initial: 'start',
      states: {
        start: {
          on: {
            CANCEL: { target: 'canceled' }
          }
        },
        canceled: {
          type: 'final'
        }
      },
      // exit: sendParent({ type: 'CHILD_CANCELED' })
      exit: ({ parent }) => {
        parent?.send({ type: 'CHILD_CANCELED' });
      }
    });
    const parent = createMachine({
      initial: 'start',
      states: {
        start: {
          invoke: {
            id: 'child',
            src: child,
            onDone: { target: 'completed' }
          },
          on: {
            CHILD_CANCELED: { target: 'canceled' }
          }
        },
        canceled: {},
        completed: {}
      }
    });

    const actorRef = createActor(parent).start();

    const invokedChild = actorRef.getSnapshot().children.child;
    assert.isDefined(invokedChild);
    invokedChild.send({
      type: 'CANCEL'
    });

    // if `xstate.done.actor.*` would be delivered first the value would be `completed`
    expect(actorRef.getSnapshot().value).toBe('canceled');
  });

  it('should be possible to complete with a null output (directly on root)', () => {
    const machine = createMachine({
      initial: 'start',
      schemas: {
        output: z.null()
      },
      states: {
        start: {
          on: {
            NEXT: { target: 'end' }
          }
        },
        end: {
          type: 'final'
        }
      },
      output: null
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'NEXT' });

    expect(actorRef.getSnapshot().output).toBe(null);
  });

  it("should be possible to complete with a null output (resolving with final state's output)", () => {
    const machine = createMachine({
      initial: 'start',
      states: {
        start: {
          on: {
            NEXT: { target: 'end' }
          }
        },
        end: {
          type: 'final',
          output: null
        }
      },
      output: ({ output }) => output
    });

    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'NEXT' });

    expect(actorRef.getSnapshot().output).toBe(null);
  });

  it('warns when a top-level final state declares invoke, on or after', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      createMachine({
        id: 'm',
        initial: 'done',
        states: {
          done: {
            type: 'final',
            invoke: { src: createMachine({}) },
            on: { go: {} },
            after: { 100: {} }
          }
        }
      });

      expect(warn).toHaveBeenCalledWith(
        'State "m.done" is final and declares "invoke", "on", "after"; final states cannot run actors or take transitions.'
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('warns when a final state declares an eventless transition', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      createMachine({
        id: 'm',
        initial: 'done',
        states: {
          done: { type: 'final', always: { target: 'other' } },
          other: {}
        }
      });

      expect(warn).toHaveBeenCalledWith(
        'State "m.done" is final and declares "always"; final states cannot run actors or take transitions.'
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('omits final-state always transitions from getNextTransitions while a sibling region is active', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const machine = createMachine({
        type: 'parallel',
        states: {
          first: {
            initial: 'done',
            states: {
              done: { type: 'final', always: { target: 'retry' } },
              retry: {}
            }
          },
          second: {
            initial: 'waiting',
            states: {
              waiting: { on: { FINISH: { target: 'done' } } },
              done: { type: 'final' }
            }
          }
        }
      });

      const [snapshot] = initialTransition(machine);
      expect(snapshot.status).toBe('active');
      expect(snapshot.value).toEqual({ first: 'done', second: 'waiting' });
      expect(getNextTransitions(snapshot).map((t) => t.eventType)).toEqual([
        'FINISH'
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it('does not take an eventless transition declared on a final state', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const entries: string[] = [];
    try {
      const machine = createMachine({
        initial: 'p',
        states: {
          p: {
            initial: 'a',
            states: {
              a: {
                entry: () => {
                  entries.push('a');
                },
                on: { GO: { target: 'b' } }
              },
              b: { type: 'final', always: { target: 'a' } }
            },
            onDone: { target: 'q' }
          },
          q: {}
        }
      });

      const actorRef = createActor(machine).start();
      entries.length = 0;
      actorRef.send({ type: 'GO' });

      expect(actorRef.getSnapshot().value).toBe('q');
      expect(entries).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it('does not start actors invoked by a top-level final state', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const spy = vi.fn();
    try {
      const machine = createMachine({
        initial: 'done',
        states: {
          done: {
            type: 'final',
            invoke: { src: createCallbackLogic(() => spy()) }
          }
        }
      });
      const [, effects] = initialTransition(machine);
      expect(effects.map((effect) => effect.type)).toEqual([
        '@xstate.terminate'
      ]);

      const actorRef = createActor(machine).start();

      expect(actorRef.getSnapshot().status).toBe('done');
      expect(spy).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('warns when a nested or parallel-region final state declares on', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      createMachine({
        id: 'nested',
        initial: 'a',
        states: {
          a: {
            initial: 'inner',
            states: {
              inner: { type: 'final', on: { go: {} } }
            }
          }
        }
      });
      createMachine({
        id: 'par',
        type: 'parallel',
        states: {
          region: { type: 'final', on: { go: {} } }
        }
      });

      expect(warn.mock.calls.map((call) => call[0])).toEqual([
        'State "nested.a.inner" is final and declares "on"; final states cannot run actors or take transitions.',
        'State "par.region" is final and declares "on"; final states cannot run actors or take transitions.'
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it('does not warn for plain final states', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      createMachine({
        initial: 'a',
        states: {
          a: {
            initial: 'inner',
            states: { inner: { type: 'final' } }
          },
          done: { type: 'final' }
        }
      });

      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('final regions under a parallel state take no transitions and start no actors', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const spy = vi.fn();
    try {
      const machine = createMachine({
        type: 'parallel',
        states: {
          a: {
            type: 'final',
            invoke: { src: createCallbackLogic(() => spy()) },
            on: { go: { target: '#b-x' } }
          },
          b: {
            initial: 'idle',
            states: { idle: {}, x: { id: 'b-x' } }
          }
        }
      });

      const actorRef = createActor(machine).start();
      actorRef.send({ type: 'go' });

      expect(spy).not.toHaveBeenCalled();
      expect(actorRef.getSnapshot().value).toEqual({ a: {}, b: 'idle' });
    } finally {
      warn.mockRestore();
    }
  });
});
