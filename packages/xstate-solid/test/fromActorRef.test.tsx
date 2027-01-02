/* @jsxImportSource @solidjs/web */
import {
  Accessor,
  Component,
  Match,
  Switch,
  createEffect,
  createSignal,
  createStore,
  flush,
  untrack,
  onSettled,
  reconcile,
  snapshot as storeSnapshot
} from 'solid-js';
import { fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import {
  ActorRef,
  ActorRefFrom,
  createActor,
  createStepLogic,
  createMachine
} from 'xstate';
import { fromActorRef, useActor } from '../src/index.ts';
import { z } from 'zod';

const createSimpleActor = <T extends unknown>(value: T) =>
  createActor(
    createStepLogic({
      context: value,
      run: () => undefined
    })
  );

describe('fromActorRef', () => {
  it('initial invoked actor should be immediately available', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const childMachine = createMachine({
      id: 'childMachine',
      initial: 'active',
      states: {
        active: {}
      }
    });
    const machine = createMachine({
      initial: 'active',
      invoke: {
        id: 'child',
        src: childMachine
      },
      states: {
        active: {}
      }
    });

    const ChildTest: Component<{ actor: ActorRefFrom<typeof childMachine> }> = (
      props
    ) => {
      const state = fromActorRef(() => props.actor);

      expect(untrack(() => state().value)).toEqual('active');
      resolve();

      return null;
    };

    const Test = () => {
      const [state] = useActor(machine);
      return (
        <ChildTest
          actor={state.children.child as ActorRefFrom<typeof childMachine>}
        />
      );
    };

    render(() => <Test />);
    return promise;
  });

  it('invoked actor should be able to receive (deferred) events that it replays when active', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const childMachine = createMachine({
      id: 'childMachine',
      initial: 'active',
      states: {
        active: {
          on: {
            FINISH: ({ parent }, enq) => {
              enq.sendTo(parent, { type: 'FINISH' });
            }
          }
        }
      }
    });
    const machine = createMachine({
      initial: 'active',
      invoke: {
        id: 'child',
        src: childMachine
      },
      states: {
        active: {
          on: { FINISH: { target: 'success' } }
        },
        success: {}
      }
    });

    const ChildTest: Component<{ actor: ActorRefFrom<typeof childMachine> }> = (
      props
    ) => {
      const state = fromActorRef(() => props.actor);

      onSettled(() => {
        expect(state().value).toEqual('active');
        props.actor.send({ type: 'FINISH' });
      });

      return null;
    };

    const Test = () => {
      const [state] = useActor(machine);
      createEffect(
        () => state.matches('success'),
        (success) => {
          if (success) {
            resolve();
          }
        }
      );

      return (
        <ChildTest
          actor={state.children.child as ActorRefFrom<typeof childMachine>}
        />
      );
    };

    render(() => <Test />);

    return promise;
  });

  it('send should update synchronously', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const machine = createMachine({
      initial: 'start',
      states: {
        start: {
          on: {
            done: { target: 'success' }
          }
        },
        success: {
          type: 'final'
        }
      }
    });

    const Spawner = () => {
      const [actorRef] = createSignal(createActor(machine).start());
      const snapshot = fromActorRef(actorRef);

      onSettled(() => {
        expect(snapshot().value).toBe('start');
        actorRef().send({ type: 'done' });
        queueMicrotask(() => {
          flush();
          expect(snapshot().value).toBe('success');
        });
      });

      return (
        <Switch fallback={null}>
          <Match when={snapshot().value === 'start'}>
            <span data-testid="start" />
          </Match>
          <Match when={snapshot().value === 'success'}>
            <span data-testid="success" />
          </Match>
        </Switch>
      );
    };

    render(() => <Spawner />);
    waitFor(() => screen.getByTestId('success')).then(() => resolve());

    return promise;
  });

  it('should only trigger effects once for nested context values', () => {
    const childMachine = createMachine({
      // types: {} as {
      //   context: {
      //     item: { count: number; total: number };
      //   };
      // },
      schemas: {
        context: z.object({
          item: z.object({
            count: z.number(),
            total: z.number()
          })
        })
      },
      id: 'childMachine',
      initial: 'active',
      context: {
        item: {
          count: 0,
          total: 0
        }
      },
      states: {
        active: {
          on: {
            // FINISH: {
            //   actions: [
            //     assign({
            //       item: ({ context }) => ({
            //         ...context.item,
            //         total: context.item.total + 1
            //       })
            //     }),

            //     sendParent({ type: 'FINISH' })
            //   ]
            // },
            FINISH: ({ parent, context }, enq) => {
              enq.sendTo(parent, { type: 'FINISH' });
              return {
                context: {
                  item: {
                    ...context.item,
                    total: context.item.total + 1
                  }
                }
              };
            },
            // COUNT: {
            //   actions: [
            //     assign({
            //       item: ({ context }) => ({
            //         ...context.item,
            //         count: context.item.count + 1
            //       })
            //     })
            //   ]
            // }
            COUNT: ({ context }) => {
              return {
                context: {
                  item: {
                    ...context.item,
                    count: context.item.count + 1
                  }
                }
              };
            }
          }
        }
      }
    });
    const machine = createMachine({
      initial: 'active',
      context: {
        actorRef: undefined as ActorRefFrom<typeof childMachine> | undefined
      } as any,
      states: {
        active: {
          entry: (_, enq) => ({
            context: {
              actorRef: enq.spawn(childMachine)
            }
          }),
          on: { FINISH: { target: 'success' } }
        },
        success: {}
      }
    });

    const ChildTest = (props: {
      actor: Readonly<ActorRefFrom<typeof childMachine>>;
    }) => {
      const snapshot = fromActorRef(() => props.actor);
      const [count, setCount] = createSignal(0);
      const [total, setTotal] = createSignal(0);
      createEffect(
        () => (snapshot() as any).context.item.count,
        () => {
          setCount((c) => c + 1);
        },
        { defer: true }
      );

      createEffect(
        () => (snapshot() as any).context.item.total,
        () => {
          setTotal((t) => t + 1);
        },
        { defer: true }
      );

      onSettled(() => {
        props.actor.send({ type: 'COUNT' });
        props.actor.send({ type: 'FINISH' });
      });

      return (
        <div>
          <div data-testid="count">{count()}</div>
          <div data-testid="total">{total()}</div>
        </div>
      );
    };

    const Test = () => {
      const [state] = useActor(machine);

      return <ChildTest actor={(state as any).context.actorRef!} />;
    };

    render(() => <Test />);
    flush();
    const countEl = screen.getByTestId('count');
    const totalEl = screen.getByTestId('total');

    // Effect should only trigger once for the count and total:
    expect(countEl.textContent).toEqual('1');
    expect(totalEl.textContent).toEqual('1');
  });

  it('initial spawned actor should be immediately available', () => {
    const childMachine = createMachine({
      id: 'childMachine',
      initial: 'active',
      states: {
        active: {}
      }
    });

    const machine = createMachine({
      initial: 'active',
      context: {
        actorRef: undefined as ActorRefFrom<typeof childMachine> | undefined
      } as any,
      states: {
        active: {
          entry: (_, enq) => ({
            context: {
              actorRef: enq.spawn(childMachine)
            }
          })
        }
      }
    });

    const ChildTest: Component<{ actor: ActorRefFrom<typeof childMachine> }> = (
      props
    ) => {
      const snapshot = fromActorRef(() => props.actor);

      expect(untrack(() => snapshot().value)).toEqual('active');

      return null;
    };

    const Test = () => {
      const [snapshot] = useActor(machine);
      const actorRef = untrack(() => (snapshot as any).context.actorRef);

      return <ChildTest actor={actorRef!} />;
    };

    render(() => <Test />);
  });

  it('should be reactive to toJSON method calls', () => {
    const machine = createMachine({
      initial: 'green',
      states: {
        green: {
          on: {
            TRANSITION: { target: 'yellow' }
          }
        },
        yellow: {
          on: {
            TRANSITION: { target: 'red' }
          }
        },
        red: {
          on: {
            TRANSITION: { target: 'green' }
          }
        }
      }
    });

    const App = () => {
      const actorRef = createActor(machine).start();
      const snapshot = fromActorRef(actorRef);
      const [toJson, setToJson] = createSignal(
        untrack(() => snapshot().toJSON())
      );
      createEffect(
        () => snapshot().value,
        () => {
          setToJson(untrack(() => snapshot().toJSON()));
        }
      );
      return (
        <div>
          <button
            data-testid="transition-button"
            onClick={() => actorRef.send({ type: 'TRANSITION' })}
          />
          <div data-testid="to-json">{(toJson() as any).value.toString()}</div>
        </div>
      );
    };

    render(() => <App />);
    const toJsonEl = screen.getByTestId('to-json');
    const transitionBtn = screen.getByTestId('transition-button');

    // Green
    expect(toJsonEl.textContent).toEqual('green');
    transitionBtn.click();
    flush();

    // Yellow
    expect(toJsonEl.textContent).toEqual('yellow');
    transitionBtn.click();
    flush();

    // Red
    expect(toJsonEl.textContent).toEqual('red');
    transitionBtn.click();
    flush();

    // Green
    expect(toJsonEl.textContent).toEqual('green');
  });

  it('should be reactive to hasTag method calls', () => {
    const machine = createMachine({
      initial: 'green',
      states: {
        green: {
          tags: 'go',
          on: {
            TRANSITION: { target: 'yellow' }
          }
        },
        yellow: {
          tags: 'go',
          on: {
            TRANSITION: { target: 'red' }
          }
        },
        red: {
          tags: ['stop', 'other'],
          on: {
            TRANSITION: { target: 'green' }
          }
        }
      } as any
    });

    const App = () => {
      const actorRef = createActor(machine).start();
      const snapshot = fromActorRef(actorRef);
      const [canGo, setCanGo] = createSignal(
        untrack(() => snapshot().hasTag('go'))
      );
      createEffect(
        () => snapshot().hasTag('go'),
        (go) => {
          setCanGo(go);
        }
      );
      return (
        <div>
          <button
            data-testid="transition-button"
            onClick={() => actorRef.send({ type: 'TRANSITION' })}
          />
          <div data-testid="can-go">{canGo().toString()}</div>
          <div data-testid="stop">{snapshot().hasTag('stop').toString()}</div>
        </div>
      );
    };

    render(() => <App />);
    const canGoEl = screen.getByTestId('can-go');
    const stopEl = screen.getByTestId('stop');
    const transitionBtn = screen.getByTestId('transition-button');

    // Green
    expect(canGoEl.textContent).toEqual('true');
    expect(stopEl.textContent).toEqual('false');
    transitionBtn.click();
    flush();

    // Yellow
    expect(canGoEl.textContent).toEqual('true');
    expect(stopEl.textContent).toEqual('false');
    transitionBtn.click();
    flush();

    // Red
    expect(canGoEl.textContent).toEqual('false');
    expect(stopEl.textContent).toEqual('true');
    transitionBtn.click();
    flush();

    // Green
    expect(canGoEl.textContent).toEqual('true');
    expect(stopEl.textContent).toEqual('false');
  });

  it('should be reactive to can method calls', () => {
    const machine = createMachine({
      initial: 'inactive',
      states: {
        inactive: {
          on: {
            TOGGLE: { target: 'active' }
          }
        },
        active: {
          on: {
            DO_SOMETHING: (_, enq) => {
              enq(() => {});
            }
          }
        }
      }
    });

    const App = () => {
      const actorRef = createActor(machine).start();
      const snapshot = fromActorRef(actorRef);
      const [canToggle, setCanToggle] = createSignal(
        untrack(() => snapshot().can({ type: 'TOGGLE' }))
      );
      createEffect(
        () => snapshot().can({ type: 'TOGGLE' }),
        (can) => {
          setCanToggle(can);
        }
      );
      return (
        <div>
          <button
            data-testid="toggle-button"
            onClick={() => actorRef.send({ type: 'TOGGLE' })}
          />
          <div data-testid="can-toggle">{canToggle().toString()}</div>
          <div data-testid="can-do-something">
            {snapshot().can({ type: 'DO_SOMETHING' }).toString()}
          </div>
        </div>
      );
    };

    render(() => <App />);
    const canToggleEl = screen.getByTestId('can-toggle');
    const canDoSomethingEl = screen.getByTestId('can-do-something');
    const toggleBtn = screen.getByTestId('toggle-button');

    expect(canToggleEl.textContent).toEqual('true');
    expect(canDoSomethingEl.textContent).toEqual('false');
    toggleBtn.click();
    flush();
    expect(canToggleEl.textContent).toEqual('false');
    expect(canDoSomethingEl.textContent).toEqual('true');
  });

  it('spawned actor should be able to receive (deferred) events that it replays when active', () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    const childMachine = createMachine({
      id: 'childMachine',
      initial: 'active',
      states: {
        active: {
          on: {
            // FINISH: { actions: sendParent({ type: 'FINISH' }) }
            FINISH: ({ parent }, enq) => {
              enq.sendTo(parent, { type: 'FINISH' });
            }
          }
        }
      }
    });
    const machine = createMachine({
      // types: {} as {
      //   context: {
      //     actorRef?: ActorRefFrom<typeof childMachine>;
      //   };
      // },
      schemas: {
        context: z.object({
          actorRef: z.custom<ActorRefFrom<typeof childMachine>>()
        })
      },
      initial: 'active',
      context: {
        actorRef: undefined as any
      },
      states: {
        active: {
          entry: ({ context }, enq) => {
            const actorRef = enq.spawn(childMachine);
            return { context: { actorRef } };
          },
          on: { FINISH: { target: 'success' } }
        },
        success: {}
      }
    });

    const ChildTest = (props: { actor: ActorRefFrom<typeof childMachine> }) => {
      const snapshot = fromActorRef(() => props.actor);
      createEffect(
        () => snapshot().value,
        (value) => {
          expect(value).toEqual('active');
        }
      );

      onSettled(() => {
        props.actor.send({ type: 'FINISH' });
      });

      return null;
    };

    const Test = () => {
      const [state] = useActor(machine);
      createEffect(
        () => state.matches('success'),
        (success) => {
          if (success) {
            resolve();
          }
        }
      );

      return <ChildTest actor={state.context.actorRef!} />;
    };

    render(() => <Test />);

    return promise;
  });

  it('should provide value from `actor.getSnapshot()` immediately', () => {
    const simpleActor = createActor(
      createStepLogic({
        context: 42,
        run: () => undefined
      })
    );

    const Test = () => {
      const snapshot = fromActorRef(simpleActor);

      return <div data-testid="state">{snapshot().context}</div>;
    };

    render(() => <Test />);

    const div = screen.getByTestId('state');

    expect(div.textContent).toEqual('42');
  });

  it('should update snapshot value when actor changes', () => {
    const Test = () => {
      const [actor, setActor] = createSignal(createSimpleActor(42));
      const snapshot = fromActorRef(actor);

      return (
        <div>
          <div data-testid="state">{snapshot().context}</div>
          <button
            data-testid="button"
            onClick={() => setActor(createSimpleActor(100))}
          />
        </div>
      );
    };

    render(() => <Test />);

    const div = screen.getByTestId('state');
    const button = screen.getByTestId('button');

    expect(div.textContent).toEqual('42');
    fireEvent.click(button);
    flush();
    expect(div.textContent).toEqual('100');
  });

  it('should update snapshot Date value when actor changes', () => {
    const Test = () => {
      const [actor, setActor] = createSignal(
        createSimpleActor(new Date('2020-08-21'))
      );
      const snapshot = fromActorRef(actor);

      return (
        <div>
          <div data-testid="state">{snapshot().context.getFullYear()}</div>
          <button
            data-testid="button"
            onClick={() => setActor(createSimpleActor(new Date('2022-08-21')))}
          />
        </div>
      );
    };

    render(() => <Test />);

    const div = screen.getByTestId('state');
    const button = screen.getByTestId('button');

    expect(div.textContent).toEqual('2020');
    fireEvent.click(button);
    flush();
    expect(div.textContent).toEqual('2022');
  });

  it('should rerender and trigger effects only on array changes', () => {
    const Test = () => {
      const [actor, setActor] = createSignal(createSimpleActor(['1', '2']));
      const snapshot = fromActorRef(actor);
      const [change, setChange] = createSignal(0);

      createEffect(
        () => snapshot().context[0],
        (first) => {
          if (first) {
            setChange((val) => val + 1);
          }
        }
      );

      return (
        <div>
          <div data-testid="change">{change()}</div>
          <div data-testid="state">{snapshot().context[1]}</div>
          <div data-testid="state-2">{snapshot().context[3]}</div>
          <button
            data-testid="button"
            onClick={() => setActor(createSimpleActor(['1', '3', '5', '8']))}
          />
        </div>
      );
    };

    render(() => <Test />);

    const div = screen.getByTestId('state');
    const div2 = screen.getByTestId('state-2');
    const changeVal = screen.getByTestId('change');
    const button = screen.getByTestId('button');

    expect(changeVal.textContent).toEqual('1');
    expect(div.textContent).toEqual('2');
    fireEvent.click(button);
    flush();
    expect(div.textContent).toEqual('3');
    expect(changeVal.textContent).toEqual('1');
    expect(div2.textContent).toEqual('8');
  });

  it('should rerender and trigger effects only on array size changes', () => {
    const Test = () => {
      const [actor, setActor] = createSignal(
        createSimpleActor(['1', '3', '5', '8'])
      );
      const snapshot = fromActorRef(actor);
      const [change, setChange] = createSignal(0);

      createEffect(
        () => snapshot().context[0],
        (first) => {
          if (first) {
            setChange((val) => val + 1);
          }
        }
      );

      return (
        <div>
          <div data-testid="change">{change()}</div>
          <div data-testid="state">{snapshot().context[1]}</div>
          <div data-testid="state-2">{snapshot().context[3]}</div>
          <button
            data-testid="button"
            onClick={() => setActor(createSimpleActor(['1', '2']))}
          />
        </div>
      );
    };

    render(() => <Test />);

    const div = screen.getByTestId('state');
    const div2 = screen.getByTestId('state-2');
    const changeVal = screen.getByTestId('change');
    const button = screen.getByTestId('button');

    expect(changeVal.textContent).toEqual('1');
    expect(div.textContent).toEqual('3');
    expect(div2.textContent).toEqual('8');
    fireEvent.click(button);
    flush();
    expect(div.textContent).toEqual('2');
    expect(changeVal.textContent).toEqual('1');
    expect(div2.textContent).toEqual('');
  });

  it('should properly handle array updates', () => {
    const numberListMachine = createMachine({
      context: {
        numbers: [1, 2, 3, 4, 5, 6]
      } as any,
      initial: 'idle',
      states: {
        idle: {
          on: {
            REMOVE_START: ({ context }: any) => ({
              context: {
                numbers: context.numbers.filter((_: any, i: any) => i !== 0)
              }
            }),
            REMOVE_END: ({ context }: any) => ({
              context: {
                numbers: context.numbers.filter(
                  (_: any, i: any) => i !== context.numbers.length - 1
                )
              }
            }),
            ADD: ({ context }) => ({
              context: {
                numbers: [
                  ...context.numbers,
                  context.numbers[context.numbers.length - 1] + 1
                ]
              }
            })
          }
        }
      }
    });

    const Test = () => {
      const [state, send] = useActor(numberListMachine);
      return (
        <div>
          <div data-testid="state">
            {(state as any).context.numbers.join(',')}
          </div>
          <button
            data-testid="remove-start"
            onClick={() => send({ type: 'REMOVE_START' })}
          />
          <button
            data-testid="remove-end"
            onClick={() => send({ type: 'REMOVE_END' })}
          />
          <button data-testid="add" onClick={() => send({ type: 'ADD' })} />
        </div>
      );
    };

    render(() => <Test />);

    const state = screen.getByTestId('state');
    const removeStart = screen.getByTestId('remove-start');
    const removeEnd = screen.getByTestId('remove-end');
    const add = screen.getByTestId('add');

    expect(state.textContent).toEqual('1,2,3,4,5,6');
    fireEvent.click(removeStart);
    flush();
    expect(state.textContent).toEqual('2,3,4,5,6');
    fireEvent.click(removeEnd);
    flush();
    expect(state.textContent).toEqual('2,3,4,5');
    fireEvent.click(add);
    flush();
    expect(state.textContent).toEqual('2,3,4,5,6');
  });

  it('should rerender and trigger effects only on object within array changes', () => {
    const arr = [
      { id: '1', value: 10 },
      { id: '2', value: 20 }
    ];
    const actorMachine = createMachine({
      context: {
        arr
      } as any,
      initial: 'idle',
      states: {
        idle: {
          on: {
            CHANGE: ({ context, event }: any) => {
              const newArr = [...context.arr];
              newArr[event.index] = {
                ...newArr[event.index],
                value: event.value
              };
              return {
                context: {
                  arr: newArr
                }
              };
            }
          }
        }
      }
    });

    const Test = () => {
      const actorRef = createActor(actorMachine).start();
      const snapshot = fromActorRef(actorRef);
      const [changeIndex0, setChangeIndex0] = createSignal(0);
      const [changeIndex1, setChangeIndex1] = createSignal(0);
      const [changeRoot, setChangeRoot] = createSignal(0);

      createEffect(
        () => !!(snapshot() as any).context.arr,
        (hasArr) => {
          if (hasArr) {
            setChangeRoot((val) => val + 1);
          }
        }
      );
      createEffect(
        () => (snapshot() as any).context.arr[0].value,
        (value) => {
          if (value) {
            setChangeIndex0((val) => val + 1);
          }
        }
      );

      createEffect(
        () => (snapshot() as any).context.arr[1].value,
        (value) => {
          if (value) {
            setChangeIndex1((val) => val + 1);
          }
        }
      );

      return (
        <div>
          <div data-testid="change-root">{changeRoot()}</div>
          <div data-testid="change-index-0">{changeIndex0()}</div>
          <div data-testid="change-index-1">{changeIndex1()}</div>
          <div data-testid="state-0">
            {(snapshot() as any).context.arr[0].value}
          </div>
          <div data-testid="state-1">
            {(snapshot() as any).context.arr[1].value}
          </div>
          <button
            data-testid="index-0-btn"
            onClick={() =>
              actorRef.send({ type: 'CHANGE', index: 0, value: -10 } as any)
            }
          />
          <button
            data-testid="index-1-btn"
            onClick={() =>
              actorRef.send({ type: 'CHANGE', index: 1, value: 22 } as any)
            }
          />
        </div>
      );
    };

    render(() => <Test />);

    const stateIndex0 = screen.getByTestId('state-0');
    const stateIndex1 = screen.getByTestId('state-1');
    const changeRootVal = screen.getByTestId('change-root');
    const changeIndex0Val = screen.getByTestId('change-index-0');
    const changeIndex1Val = screen.getByTestId('change-index-1');
    const changeIndex0Btn = screen.getByTestId('index-0-btn');
    const changeIndex1Btn = screen.getByTestId('index-1-btn');

    // Initial values
    expect(stateIndex0.textContent).toEqual('10');
    expect(stateIndex1.textContent).toEqual('20');
    expect(changeRootVal.textContent).toEqual('1');
    expect(changeIndex0Val.textContent).toEqual('1');
    expect(changeIndex1Val.textContent).toEqual('1');

    // Change index 0
    fireEvent.click(changeIndex0Btn);
    flush();

    expect(stateIndex0.textContent).toEqual('-10');
    expect(stateIndex1.textContent).toEqual('20');
    expect(changeRootVal.textContent).toEqual('1');
    expect(changeIndex0Val.textContent).toEqual('2');
    expect(changeIndex1Val.textContent).toEqual('1');

    // Change index 1
    fireEvent.click(changeIndex1Btn);
    flush();

    expect(stateIndex0.textContent).toEqual('-10');
    expect(stateIndex1.textContent).toEqual('22');
    expect(changeRootVal.textContent).toEqual('1');
    expect(changeIndex0Val.textContent).toEqual('2');
    expect(changeIndex1Val.textContent).toEqual('2');

    // Check original array was cloned and is unchanged
    expect(arr[0].value).toEqual(10);
    expect(arr[1].value).toEqual(20);
  });

  it('getSnapshot Map should match vanilla Solid behavior', () => {
    const Test = () => {
      const map1 = new Map([
        ['prop1', 'value'],
        ['prop2', '5']
      ]);
      const [actor, setActor] = createSignal(createSimpleActor(map1));
      const [signal, setSignal] = createSignal(map1);
      const snapshot = fromActorRef(actor);
      const [actorChange, setActorChange] = createSignal(0);
      const [signalChange, setSignalChange] = createSignal(0);

      createEffect(
        () => snapshot().context,
        (map) => {
          if (map.get('prop1')) {
            setActorChange((val) => val + 1);
          }
        }
      );

      createEffect(
        () => signal(),
        (map) => {
          if (map.get('prop1')) {
            setSignalChange((val) => val + 1);
          }
        }
      );

      return (
        <div>
          <div data-testid="actor-change">{actorChange()}</div>
          <div data-testid="signal-change">{signalChange()}</div>
          <div data-testid="actor-state">{signal().get('prop2')}</div>
          <div data-testid="signal-state">
            {snapshot().context.get('prop2')}
          </div>
          <button
            data-testid="button"
            onClick={() => {
              const newMap = new Map([
                ['prop1', 'value'],
                ['prop2', '10']
              ]);
              setSignal(newMap);
              setActor(createSimpleActor(newMap));
            }}
          />
        </div>
      );
    };

    render(() => <Test />);

    const actorState = screen.getByTestId('actor-state');
    const signalState = screen.getByTestId('signal-state');
    const actorChangeVal = screen.getByTestId('actor-change');
    const signalChangeVal = screen.getByTestId('signal-change');
    const button = screen.getByTestId('button');

    expect(signalChangeVal.textContent).toEqual('1');
    expect(actorChangeVal.textContent).toEqual('1');
    expect(actorState.textContent).toEqual('5');
    expect(signalState.textContent).toEqual('5');
    fireEvent.click(button);
    flush();
    expect(actorState.textContent).toEqual('10');
    expect(signalState.textContent).toEqual('10');
    expect(signalChangeVal.textContent).toEqual('2');
    expect(actorChangeVal.textContent).toEqual('2');
  });

  it('getSnapshot nested store Map should match vanilla Solid behavior', () => {
    const Test = () => {
      const map1 = new Map([
        ['prop1', 'value'],
        ['prop2', '5']
      ]);
      const [actor, setActor] = createSignal(
        createSimpleActor({ value: map1 })
      );
      const [signal, setSignal] = createStore({ value: map1 });
      const snapshot = fromActorRef(actor);
      const [actorChange, setActorChange] = createSignal(0);
      const [signalChange, setSignalChange] = createSignal(0);

      createEffect(
        () => snapshot().context.value,
        (map) => {
          if (map.get('prop1')) {
            setActorChange((val) => val + 1);
          }
        }
      );

      createEffect(
        () => signal.value,
        (map) => {
          if (map.get('prop1')) {
            setSignalChange((val) => val + 1);
          }
        }
      );

      return (
        <div>
          <div data-testid="actor-change">{actorChange()}</div>
          <div data-testid="signal-change">{signalChange()}</div>
          <div data-testid="actor-state">{signal.value.get('prop2')}</div>
          <div data-testid="signal-state">
            {snapshot().context.value.get('prop2')}
          </div>
          <button
            data-testid="change-button"
            onClick={() => {
              const newMap = new Map([
                ['prop1', 'value'],
                ['prop2', '10']
              ]);
              setSignal(reconcile({ value: newMap }, null));
              setActor(createSimpleActor({ value: newMap }));
            }}
          />
          <button
            data-testid="button"
            onClick={() => {
              const newMap = new Map([
                ['prop1', 'value'],
                ['prop2', '10']
              ]);
              setSignal(reconcile({ value: newMap }, null));
              setActor(createSimpleActor({ value: newMap }));
            }}
          />
        </div>
      );
    };

    render(() => <Test />);

    const actorState = screen.getByTestId('actor-state');
    const signalState = screen.getByTestId('signal-state');
    const actorChangeVal = screen.getByTestId('actor-change');
    const signalChangeVal = screen.getByTestId('signal-change');
    const button = screen.getByTestId('button');

    expect(signalChangeVal.textContent).toEqual('1');
    expect(actorChangeVal.textContent).toEqual('1');
    expect(actorState.textContent).toEqual('5');
    expect(signalState.textContent).toEqual('5');
    fireEvent.click(button);
    flush();
    expect(actorState.textContent).toEqual('10');
    expect(signalState.textContent).toEqual('10');
    expect(signalChangeVal.textContent).toEqual('2');
    expect(actorChangeVal.textContent).toEqual('2');
  });

  it('should also work with services', () => {
    const counterMachine = createMachine({
      id: 'counter',
      initial: 'active',
      context: { count: 0 } as any,
      states: {
        active: {
          on: {
            INC: ({ context }) => ({
              context: { count: context.count + 1 }
            }),
            SOMETHING: ({ context, event, guards, actions }, enq) => {
              enq(() => {
                /* do nothing */
              });
            }
          }
        }
      }
    });
    const counterService = createActor(counterMachine).start();

    const Counter = () => {
      const snapshot = fromActorRef(counterService);

      return (
        <div
          data-testid="count"
          onClick={() => {
            counterService.send({ type: 'INC' });
            counterService.send({ type: 'FAKE' });
          }}
        >
          {(snapshot() as any).context.count}
        </div>
      );
    };

    render(() => (
      <div>
        <Counter />
        <Counter />
      </div>
    ));

    const countEls = screen.getAllByTestId('count');

    expect(countEls.length).toBe(2);

    countEls.forEach((countEl) => {
      expect(countEl.textContent).toBe('0');
    });

    counterService.send({ type: 'INC' });
    flush();

    countEls.forEach((countEl) => {
      expect(countEl.textContent).toBe('1');
    });
  });

  it(`actor should not reevaluate a scope depending on state.matches when state.value doesn't change`, () => {
    const { resolve, promise } = Promise.withResolvers<void>();
    vi.useFakeTimers();

    const machine = createMachine({
      context: {
        counter: 0
      } as any,
      initial: 'idle',
      states: {
        idle: {
          on: {
            INC: ({ context }) => ({
              context: { counter: context.counter + 1 }
            })
          }
        }
      }
    });

    const counterService = createActor(machine).start();

    const Comp = () => {
      let calls = 0;
      const snapshot = fromActorRef(counterService);

      createEffect(
        () => snapshot().matches('idle'),
        () => {
          calls++;
        }
      );

      onSettled(() => {
        counterService.send({ type: 'INC' });
        counterService.send({ type: 'INC' });
        counterService.send({ type: 'INC' });
        setTimeout(() => {
          counterService.send({ type: 'INC' });
          setTimeout(() => {
            counterService.send({ type: 'INC' });
            setTimeout(() => {
              expect(calls).toBe(1);
              resolve();
            }, 100);
          });
        });
      });

      return null;
    };

    render(() => <Comp />);
    vi.advanceTimersByTime(110);

    return promise;
  });

  it('actor should be updated when it changes shallow', () => {
    const counterMachine = createMachine({
      id: 'counter',
      initial: 'active',
      context: { count: 0 } as any,
      states: {
        active: {
          on: {
            INC: ({ context }) => ({
              context: { count: context.count + 1 }
            }),
            SOMETHING: ({ context, event, guards, actions }, enq) => {
              enq(() => actions['doSomething']({ context, event } as any));
            }
          }
        }
      }
    });

    const counterService1 = createActor(counterMachine).start();
    const counterService2 = createActor(counterMachine).start();

    const Counter = (props: {
      counterRef: Accessor<ActorRefFrom<typeof counterMachine>>;
    }) => {
      const snapshot = fromActorRef(props.counterRef);

      return (
        <div>
          <button
            data-testid="inc"
            onClick={(_) => props.counterRef().send({ type: 'INC' })}
          />
          <div data-testid="count">{(snapshot() as any).context.count}</div>
        </div>
      );
    };
    const CounterParent = () => {
      const [service, setService] = createSignal(counterService1);

      return (
        <div>
          <button
            data-testid="change-service"
            onClick={() => setService(counterService2)}
          />
          <Counter counterRef={service} />
        </div>
      );
    };

    render(() => <CounterParent />);

    const changeServiceButton = screen.getByTestId('change-service');
    const incButton = screen.getByTestId('inc');
    const countEl = screen.getByTestId('count');

    expect(countEl.textContent).toBe('0');
    fireEvent.click(incButton);
    flush();
    expect(countEl.textContent).toBe('1');
    fireEvent.click(changeServiceButton);
    flush();
    expect(countEl.textContent).toBe('0');
  });

  it('actor should be updated when it changes deep', () => {
    const counterMachine2 = createMachine({
      id: 'counter',
      initial: 'active',
      context: { subCount: { subCount1: { subCount2: { count: 0 } } } } as any,
      states: {
        active: {
          on: {
            INC: ({ context }) => ({
              context: {
                subCount: {
                  ...context.subCount,
                  subCount1: {
                    ...context.subCount.subCount1,
                    subCount2: {
                      ...context.subCount.subCount1.subCount2,
                      count: context.subCount.subCount1.subCount2.count + 1
                    }
                  }
                }
              }
            }),
            SOMETHING: ({ context, event, guards, actions }, enq) => {
              enq(() => actions['doSomething']({ context, event } as any));
            }
          }
        }
      }
    });
    const counterService1 = createActor(counterMachine2).start();
    const counterService2 = createActor(counterMachine2).start();

    const Counter = (props: {
      counterRef: Accessor<ActorRefFrom<typeof counterMachine2>>;
    }) => {
      const snapshot = fromActorRef(props.counterRef);

      return (
        <div>
          <button
            data-testid="inc"
            onClick={(_) => props.counterRef().send({ type: 'INC' })}
          />
          <div data-testid="count">
            {(snapshot() as any).context.subCount.subCount1.subCount2.count}
          </div>
        </div>
      );
    };
    const CounterParent = () => {
      const [service, setService] = createSignal(counterService1);

      return (
        <div>
          <button
            data-testid="change-service"
            onClick={() => setService(counterService2)}
          />
          <Counter counterRef={service} />
        </div>
      );
    };

    render(() => <CounterParent />);

    const changeServiceButton = screen.getByTestId('change-service');
    const incButton = screen.getByTestId('inc');
    const countEl = screen.getByTestId('count');

    expect(countEl.textContent).toBe('0');
    fireEvent.click(incButton);
    flush();
    expect(countEl.textContent).toBe('1');
    fireEvent.click(changeServiceButton);
    flush();
    expect(countEl.textContent).toBe('0');
    fireEvent.click(incButton);
    flush();
    expect(countEl.textContent).toBe('1');
  });

  it('actor should only trigger effect of directly tracked value', () => {
    const counterMachine2 = createMachine({
      id: 'counter',
      initial: 'active',
      context: { subCount: { subCount1: { subCount2: { count: 0 } } } } as any,
      states: {
        active: {
          on: {
            INC: ({ context }) => ({
              context: {
                subCount: {
                  ...context.subCount,
                  subCount1: {
                    ...context.subCount.subCount1,
                    subCount2: {
                      ...context.subCount.subCount1.subCount2,
                      count: context.subCount.subCount1.subCount2.count + 1
                    }
                  }
                }
              }
            }),
            SOMETHING: ({ context, event, guards, actions }, enq) => {
              enq(() => actions['doSomething']({ context, event } as any));
            }
          }
        }
      }
    });

    const Counter = () => {
      const counterService = createActor(counterMachine2).start();
      const snapshot = fromActorRef(counterService);
      const [effectCount, setEffectCount] = createSignal(0);
      createEffect(
        () => (snapshot() as any).context.subCount.subCount1,
        () => {
          setEffectCount((prev) => prev + 1);
        },
        {
          defer: true
        }
      );
      return (
        <div>
          <button
            data-testid="inc"
            onClick={(_) => counterService.send({ type: 'INC' })}
          />
          <div data-testid="effect-count">{effectCount()}</div>
          <div data-testid="count">
            {(snapshot() as any).context.subCount.subCount1.subCount2.count}
          </div>
        </div>
      );
    };

    render(() => <Counter />);

    const incButton = screen.getByTestId('inc');
    const countEl = screen.getByTestId('count');
    const effectCountEl = screen.getByTestId('effect-count');

    expect(countEl.textContent).toBe('0');
    fireEvent.click(incButton);
    flush();
    expect(countEl.textContent).toBe('1');
    expect(effectCountEl.textContent).toBe('0');
    fireEvent.click(incButton);
    flush();
    expect(countEl.textContent).toBe('2');
    expect(effectCountEl.textContent).toBe('0');
  });

  it('referenced object in context should not update both services', () => {
    const latestValue = { value: 100 };
    const machine = createMachine({
      initial: 'initial',
      context: {
        latestValue
      } as any,
      states: {
        initial: {
          on: {
            INC: ({ context }) => ({
              context: {
                latestValue: {
                  value: context.latestValue.value + 1
                }
              }
            })
          }
        }
      }
    });

    const Test = () => {
      const actorRef1 = createActor(machine).start();
      const actorRef2 = createActor(machine).start();
      const snapshot1 = fromActorRef(actorRef1);
      const snapshot2 = fromActorRef(actorRef2);

      return (
        <div>
          <div>
            <button
              data-testid="inc-machine1"
              onClick={() => actorRef1.send({ type: 'INC' })}
            >
              INC 1
            </button>
            <div data-testid="value-machine1">
              {(snapshot1() as any).context.latestValue.value}
            </div>
          </div>
          <div>
            <button
              data-testid="inc-machine2"
              onClick={() => actorRef2.send({ type: 'INC' })}
            >
              INC 1
            </button>
            <div data-testid="value-machine2">
              {(snapshot2() as any).context.latestValue.value}
            </div>
          </div>
        </div>
      );
    };

    render(() => <Test />);

    const machine1Value = screen.getByTestId('value-machine1');
    const machine2Value = screen.getByTestId('value-machine2');
    const incMachine1 = screen.getByTestId('inc-machine1');
    const incMachine2 = screen.getByTestId('inc-machine2');

    expect(machine1Value.textContent).toEqual('100');
    expect(machine2Value.textContent).toEqual('100');

    fireEvent.click(incMachine1);

    flush();

    expect(machine1Value.textContent).toEqual('101');
    expect(machine2Value.textContent).toEqual('100');

    fireEvent.click(incMachine2);

    flush();

    expect(machine1Value.textContent).toEqual('101');
    expect(machine2Value.textContent).toEqual('101');
  });

  it('should work with initially deferred actors spawned in lazy context', () => {
    const childMachine = createMachine({
      initial: 'one',
      states: {
        one: {
          on: { NEXT: { target: 'two' } }
        },
        two: {}
      }
    });

    const machine = createMachine({
      context: ({ spawn }): { ref: ActorRef<any, any> } => ({
        ref: spawn(childMachine)
      }),
      initial: 'waiting',
      states: {
        waiting: {
          on: { TEST: { target: 'success' } }
        },
        success: {
          type: 'final'
        }
      }
    });

    const App = () => {
      const [snapshot] = useActor(machine);
      const childRef = untrack(() => (snapshot as any).context.ref);
      const childSnapshot = fromActorRef(childRef);

      return (
        <div>
          <div data-testid="child-state">{childSnapshot().value}</div>
          <button
            data-testid="child-send"
            onClick={() => childRef.send({ type: 'NEXT' })}
          />
        </div>
      );
    };

    render(() => <App />);

    const elState = screen.getByTestId('child-state');
    const elSend = screen.getByTestId('child-send');
    expect(elState.textContent).toEqual('one');
    fireEvent.click(elSend);
    flush();

    expect(elState.textContent).toEqual('two');
  });
});

it('observes actor updates between setup and effect subscription', () => {
  const actor = createActor(
    createMachine({
      context: { count: 0 },
      on: { INC: ({ context }) => ({ context: { count: context.count + 1 } }) }
    })
  ).start();
  render(() => {
    const snapshot = fromActorRef(actor);
    actor.send({ type: 'INC' });
    return <div data-testid="setup-count">{snapshot().context.count}</div>;
  });
  expect(screen.getByTestId('setup-count').textContent).toBe('1');
  actor.stop();
});

it.each([false, true])(
  'exposes terminal actor errors, initially errored: %s',
  (initiallyErrored) => {
    const actor = createActor(
      createMachine({
        on: {
          FAIL: () => {
            throw new Error('failed');
          }
        }
      })
    );
    actor.subscribe({ error: () => {} });
    actor.start();
    if (initiallyErrored) actor.send({ type: 'FAIL' });
    render(() => {
      const snapshot = fromActorRef(actor);
      return <div data-testid="terminal-status">{snapshot().status}</div>;
    });
    if (!initiallyErrored) actor.send({ type: 'FAIL' });
    flush();
    expect(screen.getByTestId('terminal-status').textContent).toBe('error');
  }
);

it('updates fromActorRef on actor error without swallowing unhandled errors', () => {
  vi.useFakeTimers();
  try {
    const actor = createActor(
      createMachine({
        on: {
          FAIL: () => {
            throw new Error('failed');
          }
        }
      })
    ).start();
    render(() => {
      const snapshot = fromActorRef(actor);
      return <div data-testid="passive-status">{snapshot().status}</div>;
    });
    flush();
    expect(screen.getByTestId('passive-status').textContent).toBe('active');

    const priorTimerCount = vi.getTimerCount();
    actor.send({ type: 'FAIL' });
    flush();

    expect(actor.getSnapshot().status).toBe('error');
    expect(screen.getByTestId('passive-status').textContent).toBe('error');
    expect(vi.getTimerCount()).toBe(priorTimerCount + 1);
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

it('does not suppress unhandled errors when subscribing to an already errored actor', () => {
  vi.useFakeTimers();
  try {
    const actor = createActor(
      createMachine({
        on: {
          FAIL: () => {
            throw new Error('failed');
          }
        }
      })
    ).start();
    const priorTimerCount = vi.getTimerCount();
    actor.send({ type: 'FAIL' });

    render(() => {
      const snapshot = fromActorRef(actor);
      return <div data-testid="late-passive-status">{snapshot().status}</div>;
    });
    flush();

    expect(actor.getSnapshot().status).toBe('error');
    expect(screen.getByTestId('late-passive-status').textContent).toBe('error');

    vi.runOnlyPendingTimers();
    expect(vi.getTimerCount()).toBe(priorTimerCount + 1);
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

it('updates useActor on actor error without swallowing unhandled errors', () => {
  vi.useFakeTimers();
  try {
    const machine = createMachine({
      on: {
        FAIL: () => {
          throw new Error('failed');
        }
      }
    });
    let sendEvent!: (event: { type: 'FAIL' }) => void;
    let actorRef!: ActorRefFrom<typeof machine>;
    render(() => {
      const [snapshot, send, actor] = useActor(machine);
      sendEvent = send;
      actorRef = actor;
      return (
        <div data-testid="use-actor-passive-status">{snapshot.status}</div>
      );
    });
    flush();
    expect(screen.getByTestId('use-actor-passive-status').textContent).toBe(
      'active'
    );

    const priorTimerCount = vi.getTimerCount();
    sendEvent({ type: 'FAIL' });
    flush();

    expect(actorRef.getSnapshot().status).toBe('error');
    expect(screen.getByTestId('use-actor-passive-status').textContent).toBe(
      'error'
    );
    expect(vi.getTimerCount()).toBe(priorTimerCount + 1);
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

it('preserves parent onError recovery without scheduling unhandled errors when observing an invoked child', () => {
  vi.useFakeTimers();
  try {
    const childMachine = createMachine({
      id: 'failingChild',
      on: {
        FAIL: () => {
          throw new Error('failed');
        }
      }
    });
    const parentMachine = createMachine({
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
    });
    const parent = createActor(parentMachine).start();
    const childRef = parent.getSnapshot().children.child as ActorRefFrom<
      typeof childMachine
    >;

    render(() => {
      const parentSnapshot = fromActorRef(parent);
      const childSnapshot = fromActorRef(() => childRef);
      return (
        <div>
          <div data-testid="parent-state">{String(parentSnapshot().value)}</div>
          <div data-testid="child-status">{childSnapshot().status}</div>
        </div>
      );
    });
    flush();

    expect(screen.getByTestId('parent-state').textContent).toBe('working');
    expect(screen.getByTestId('child-status').textContent).toBe('active');

    const priorTimerCount = vi.getTimerCount();
    childRef.send({ type: 'FAIL' });
    flush();

    expect(parent.getSnapshot().status).toBe('active');
    expect(parent.getSnapshot().value).toBe('recovered');
    expect(screen.getByTestId('parent-state').textContent).toBe('recovered');
    expect(childRef.getSnapshot().status).toBe('error');
    expect(screen.getByTestId('child-status').textContent).toBe('error');
    expect(vi.getTimerCount()).toBe(priorTimerCount);
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

it('replaces array and object context values without changing source data', () => {
  const actor = createActor(
    createMachine({
      schemas: { events: { SET: z.object({ value: z.any() }) } },
      context: { value: [1, 2] as any },
      on: { SET: ({ event }) => ({ context: { value: event.value } }) }
    })
  ).start();
  let selected!: ReturnType<typeof fromActorRef<typeof actor>>;
  render(() => {
    selected = fromActorRef(actor);
    return <div />;
  });
  const shared = { nested: 6 };
  const object: any = { item: 3, left: shared, right: shared };
  object.self = object;
  actor.send({ type: 'SET', value: object });
  flush();
  expect(Array.isArray(selected().context.value)).toBe(false);
  expect(selected().context.value.item).toBe(3);
  expect(selected().context.value.left).toBe(selected().context.value.right);
  expect(selected().context.value.self).toBe(selected().context.value);
  const array: any[] = [{ item: 4 }];
  array.push(array);
  actor.send({ type: 'SET', value: array });
  flush();
  expect(Array.isArray(selected().context.value)).toBe(true);
  expect(selected().context.value[1]).toBe(selected().context.value);
  actor.send({ type: 'SET', value: [{ item: 5 }] });
  flush();
  expect(array[0].item).toBe(4);
  expect(object.item).toBe(3);
  actor.stop();
});

const deepFreeze = <T,>(value: T): T => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

it.each([
  ['unfrozen (production)', false],
  ['frozen (development)', true]
])('passes %s snapshots to the store without copying them', (_, frozen) => {
  const prepare = (snapshot: any) => (frozen ? deepFreeze(snapshot) : snapshot);
  let current: any = prepare({
    status: 'active',
    context: { other: { value: 1 }, list: [{ id: 1, done: false }] }
  });
  const observers = new Set<(snapshot: any) => void>();
  const actor: any = {
    getSnapshot: () => current,
    subscribe: (observer: any) => {
      const next = typeof observer === 'function' ? observer : observer.next;
      observers.add(next);
      return { unsubscribe: () => observers.delete(next) };
    }
  };
  const emit = (next: any) => {
    current = prepare(next);
    observers.forEach((observer) => observer(next));
  };

  let otherRuns = 0;
  let doneRuns = 0;
  let selected!: Accessor<any>;
  render(() => {
    selected = fromActorRef(actor);
    createEffect(
      () => selected().context.other.value,
      () => {
        otherRuns++;
      }
    );
    createEffect(
      () => selected().context.list[0].done,
      () => {
        doneRuns++;
      }
    );
    return <div />;
  });
  flush();

  const first = current;
  expect(storeSnapshot(selected().context)).toBe(first.context);
  expect(Object.isFrozen(first.context.list[0])).toBe(frozen);

  emit({
    ...first,
    context: {
      ...first.context,
      list: [{ ...first.context.list[0], done: true }]
    }
  });
  flush();

  expect(selected().context.list[0].done).toBe(true);
  expect(storeSnapshot(selected().context.other)).toBe(first.context.other);
  expect(otherRuns).toBe(1);
  expect(doneRuns).toBe(2);
});
