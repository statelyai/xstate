import { machineFromJSON } from '../src/machineFromJSON';
import {
  type AnyStateMachine,
  createActor,
  createAsyncLogic,
  createMachine,
  createObservableLogic,
  initialTransition,
  transition,
  machineToJSON,
  SimulatedClock,
  type EventRejection,
  type MachineJSON,
  type TransitionJSON
} from '../src/index.ts';
import { standardSchemaValidator } from '../src/validation/index.ts';
import { BehaviorSubject } from 'rxjs';
import { z } from 'zod';

import * as machineSchema from '../src/machine.schema.json';

import Ajv from 'ajv';

const ajv = new Ajv();
const validate = ajv.compile(machineSchema);

const jsEvaluator = ({ source, scope }: any) =>
  Function('scope', `with (scope) { return (${source}); }`)(scope);

function expectSchemaValid(json: unknown) {
  validate(json);
  expect(validate.errors).toBeNull();
}

function expectSchemaInvalid(json: unknown) {
  validate(json);
  expect(validate.errors).not.toBeNull();
}

describe('json', () => {
  it('should serialize the machine', () => {
    const machine = machineFromJSON(
      {
        id: 'machine',
        initial: 'foo',
        version: '1.0.0',
        context: {
          number: 0,
          string: 'hello'
        },
        invoke: [{ id: 'invokeId', src: 'invokeSrc' }],
        states: {
          testActions: {
            invoke: [{ id: 'invokeId', src: 'invokeSrc' }],
            entry: [
              { type: 'stringActionType' },
              {
                type: 'objectActionType'
              },
              {
                type: 'objectActionTypeWithExec',
                params: { other: 'any' }
              }
            ],
            on: {
              TO_FOO: {
                target: [
                  'testParallel.one.inactive',
                  'testParallel.two.inactive'
                ],
                guard: { type: 'isString', params: { string: 'hello' } }
              }
            },
            after: {
              1000: { target: 'bar' }
            }
          },
          foo: {},
          bar: {},
          testHistory: {
            type: 'history',
            history: 'deep',
            target: 'foo'
          },
          testFinal: {
            type: 'final',
            output: {
              something: 'else'
            }
          },
          testParallel: {
            type: 'parallel',
            states: {
              one: {
                initial: 'inactive',
                states: {
                  inactive: {}
                }
              },
              two: {
                initial: 'inactive',
                states: {
                  inactive: {}
                }
              }
            }
          }
        },
        output: { result: 42 }
      },
      {
        actors: {
          invokeSrc: createAsyncLogic({
            run: () => new Promise(() => {})
          })
        },
        actions: {
          stringActionType: () => {},
          objectActionType: () => {},
          objectActionTypeWithExec: () => {}
        },
        guards: {
          isString: () => true
        }
      }
    );

    const json = JSON.parse(JSON.stringify(machineToJSON(machine)));

    try {
      validate(json);
    } catch (err: any) {
      throw new Error(JSON.stringify(JSON.parse(err.message), null, 2));
    }

    expect(validate.errors).toBeNull();
  });

  it('should validate serialized code expressions', () => {
    const entry = () => {};
    const transition = () => ({ target: 'done' });
    const machine = createMachine({
      guards: {
        isReady: () => true
      },
      initial: 'idle',
      states: {
        idle: {
          entry,
          on: {
            GO: transition
          }
        },
        routed: {
          id: 'routed',
          route: () => true
        },
        done: {}
      }
    });

    const json = JSON.parse(JSON.stringify(machineToJSON(machine)));

    validate(json);

    expect(validate.errors).toBeNull();
  });

  it('revives serialized code actions and transitions with evaluators', () => {
    const entry = ({ context }: any) => ({
      context: { count: context.count + 1 }
    });
    const transition = ({ context }: any) =>
      context.count === 1 ? { target: 'done' } : undefined;
    const machine = createMachine({
      context: { count: 0 },
      initial: 'idle',
      states: {
        idle: {
          entry,
          on: {
            GO: transition
          }
        },
        done: {}
      }
    });
    const json = JSON.parse(JSON.stringify(machineToJSON(machine)));
    const evaluator = ({ source, scope }: any) => {
      const fn = Function(`return (${source});`)();
      return fn(scope, scope.enq);
    };

    const actor = createActor(
      machineFromJSON(json, {
        evaluators: { ts: evaluator }
      })
    ).start();

    expect(actor.getSnapshot().context).toEqual({ count: 1 });

    actor.send({ type: 'GO' });

    expect(actor.getSnapshot().value).toBe('done');
  });

  describe('transitions with a `to` function', () => {
    const evaluators = {
      ts: ({ source, scope }: any) =>
        Function(`return (${source});`)()(scope, scope.enq)
    };
    const revive = (machine: AnyStateMachine) => {
      const json = JSON.parse(JSON.stringify(machineToJSON(machine)));
      expectSchemaValid(json);
      const revived = machineFromJSON(json, { evaluators });
      expect(machineToJSON(revived)).toEqual(json);
      return revived;
    };

    it.each([
      ['on', { on: { GO: { to: () => ({ target: 'done' }) } } }],
      ['always', { always: { to: () => ({ target: 'done' }) } }],
      ['after', { after: { 10: { to: () => ({ target: 'done' }) } } }],
      [
        'onError',
        {
          on: {
            GO: (_: any, enq: any) => {
              enq(() => {
                throw new Error('oops');
              });
            }
          },
          onError: { to: () => ({ target: 'done' }) }
        }
      ]
    ])('revives them in `%s`', (_, idle) => {
      const clock = new SimulatedClock();
      const machine = createMachine({
        initial: 'idle',
        states: { idle, done: {} }
      } as any);
      const actor = createActor(revive(machine), { clock }).start();

      actor.send({ type: 'GO' });
      clock.increment(10);

      expect(actor.getSnapshot().value).toBe('done');
    });

    it('keeps `matches`, `description` and `meta`', () => {
      const machine = createMachine({
        context: { count: 0 },
        on: {
          ADD: {
            description: 'Add to the count',
            meta: { label: 'add' },
            matches: { enabled: true },
            to: ({ context, event }: any) => ({
              context: { count: context.count + event.by }
            })
          }
        }
      } as any);
      const actor = createActor(revive(machine)).start();

      actor.send({ type: 'ADD', enabled: false, by: 2 });
      expect(actor.getSnapshot().context).toEqual({ count: 0 });

      actor.send({ type: 'ADD', enabled: true, by: 2 });
      expect(actor.getSnapshot().context).toEqual({ count: 2 });
      expect(actor.logic.root.on.ADD[0]).toMatchObject({
        description: 'Add to the count',
        meta: { label: 'add' }
      });
    });

    it.each([
      ['`to`', (fn: any) => ({ to: fn })],
      ['bare', (fn: any) => fn]
    ])('gives a %s function its full arguments', async (_, wrap) => {
      const machine = createMachine({
        context: { result: undefined },
        actors: {
          job: createAsyncLogic({ run: async () => ({ name: 'David' }) })
        },
        initial: 'working',
        states: {
          working: {
            invoke: {
              src: 'job',
              onDone: wrap(({ output, value, system, parent, self }: any) => ({
                target: 'done',
                context: {
                  result: {
                    name: output.name,
                    value,
                    sameSystem: system === self.system,
                    parent
                  }
                }
              }))
            }
          },
          done: { type: 'final' }
        }
      } as any);
      const json = JSON.parse(JSON.stringify(machineToJSON(machine)));
      const revived = machineFromJSON(json, {
        evaluators,
        actors: {
          job: createAsyncLogic({ run: async () => ({ name: 'David' }) })
        }
      });

      for (const logic of [machine as AnyStateMachine, revived]) {
        const actor = createActor(logic).start();
        await vi.waitFor(() => expect(actor.getSnapshot().value).toBe('done'));
        expect(actor.getSnapshot().context.result).toEqual({
          name: 'David',
          value: 'working',
          sameSystem: true,
          parent: undefined
        });
      }
    });

    it.each([
      ['to', { to: () => ({ target: 'done' }) }],
      ['target', { target: 'done' }]
    ])('passes completion output to the %s input mapper', (_, transition) => {
      const machine = createMachine({
        initial: 'working',
        states: {
          working: {
            initial: 'finished',
            states: { finished: { type: 'final', output: { name: 'David' } } },
            onDone: {
              ...transition,
              input: ({ output }: any) => ({ name: output.name })
            }
          },
          done: {}
        }
      } as any);

      for (const logic of [machine as AnyStateMachine, revive(machine)]) {
        const [snapshot] = initialTransition(logic);
        expect(snapshot.value).toBe('done');
        expect(Object.values(snapshot.getInputs())).toEqual([
          { name: 'David' }
        ]);
      }
    });

    it('uses the wrapper `input` when the result has none', () => {
      const machine = createMachine({
        initial: 'idle',
        states: {
          idle: {
            on: {
              GO: {
                input: { name: 'fallback' },
                to: ({ event }: any) => ({
                  target: 'done',
                  ...(event.name && { input: { name: event.name } })
                })
              }
            }
          },
          done: {}
        }
      } as any);
      const getInput = (event: any) => {
        const actor = createActor(revive(machine)).start();
        actor.send(event);
        return Object.values(actor.getSnapshot().getInputs())[0];
      };

      expect(getInput({ type: 'GO' })).toEqual({ name: 'fallback' });
      expect(getInput({ type: 'GO', name: 'own' })).toEqual({ name: 'own' });
    });

    it('only extends evaluator scope for transition functions', () => {
      const scopes = new Map<string, Record<string, unknown>>();
      const actor = createActor(
        machineFromJSON(
          {
            '@exprLang': 'test',
            context: { count: { '@expr': 'initial' } },
            on: {
              GO: { guard: { '@expr': 'allow' }, to: { '@expr': 'update' } },
              NEXT: { '@expr': 'bare' },
              END: { actions: [{ '@expr': 'record' }] }
            }
          },
          {
            evaluators: {
              test: ({ source, scope }) => {
                scopes.set(source, scope);
                if (source === 'initial') return 0;
                if (source === 'allow') return true;
                return {};
              }
            }
          }
        )
      ).start();
      actor.send({ type: 'GO' });
      actor.send({ type: 'NEXT' });
      actor.send({ type: 'END' });
      for (const name of ['initial', 'allow', 'record']) {
        const scope = scopes.get(name)!;
        for (const key of ['value', 'output', 'parent', 'system']) {
          expect(Object.hasOwn(scope, key)).toBe(false);
        }
      }
      expect(scopes.get('allow')).not.toHaveProperty('enq');
      for (const name of ['update', 'bare']) {
        const scope = scopes.get(name)!;
        expect(scope.enq).toBeTypeOf('function');
        expect(scope.system).toBe(actor.system);
        expect(scope.self).toBe(actor);
        expect(Object.hasOwn(scope, 'parent')).toBe(true);
      }
      const [initial] = initialTransition(actor.logic);
      transition(actor.logic, initial, { type: 'GO' });
      const pureScope = scopes.get('update')!;
      for (const key of ['self', 'parent', 'system']) {
        expect(Object.getOwnPropertyDescriptor(pureScope, key)?.get).toBeTypeOf(
          'function'
        );
      }
      actor.stop();
    });

    it('types transition functions separately from actions and rejection', () => {
      const to = { '@expr': 'submit' };
      const valid: TransitionJSON = { to, input: { id: 1 } };
      // @ts-expect-error A transition function cannot also list actions.
      const actions: TransitionJSON = { to, actions: [] };
      // @ts-expect-error A rejecting transition cannot also run a function.
      const reject: TransitionJSON = { to, reject: [{ type: 'no' }] };
      expectSchemaValid({ on: { GO: valid } });
      expectSchemaInvalid({ on: { GO: actions } });
      expectSchemaInvalid({ on: { GO: reject } });
    });

    it('rejects invalid `to` definitions', () => {
      const load = (GO: any) => () =>
        machineFromJSON({ on: { GO } } as any, { evaluators });
      const to = { '@code': '() => ({})', '@lang': 'ts' };

      expectSchemaInvalid({ on: { GO: { to: 'done' } } });
      expectSchemaInvalid({ on: { GO: { to, actions: [] } } });
      expectSchemaInvalid({ on: { GO: { to, reject: [{ type: 'no' }] } } });
      expect(load({ to: 'done' })).toThrow('at $.on.GO.to');
      expect(load({ to, actions: [] })).toThrow('both to and actions');
      expect(load({ to, reject: [{ type: 'no' }] })).toThrow('cannot have');
      expect(() => machineFromJSON({ on: { GO: { to } } })).toThrow(
        "Missing evaluator for @lang 'ts' at $.on.GO.to"
      );
    });
  });

  it('exposes named sources to revived code expressions', () => {
    const isOk = (ok: boolean) => ok;
    const track = vi.fn();
    const machine = createMachine({
      context: { ok: true },
      actions: { track },
      guards: { isOk },
      initial: 'idle',
      states: {
        idle: {
          entry: ({ actions }, enq) => {
            enq(actions.track);
          },
          on: {
            GO: ({ context, guards }) => {
              if (!guards.isOk(context.ok)) return;
              return { target: 'done' };
            }
          }
        },
        done: {}
      }
    });
    const json = JSON.parse(JSON.stringify(machineToJSON(machine)));
    const evaluator = ({ source, scope }: any) => {
      const fn = Function(`return (${source});`)();
      return fn(scope, scope.enq);
    };

    const actor = createActor(
      machineFromJSON(json, {
        actions: { track },
        guards: { isOk },
        evaluators: { ts: evaluator }
      })
    ).start();

    expect(track).toHaveBeenCalledTimes(1);

    actor.send({ type: 'GO' });

    expect(actor.getSnapshot().value).toBe('done');
  });

  it('revives serialized code routes with evaluators', () => {
    const machine = createMachine({
      initial: 'idle',
      states: {
        blocked: {
          id: 'blocked',
          route: () => false
        },
        idle: {
          id: 'idle',
          route: {}
        }
      }
    });
    const json = JSON.parse(JSON.stringify(machineToJSON(machine)));
    const evaluator = ({ source, scope }: any) => {
      const fn = Function(`return (${source});`)();
      return fn(scope);
    };

    expect(json.states.blocked.route).toMatchInlineSnapshot(`
      {
        "@code": "() => false",
        "@lang": "ts",
      }
    `);

    const actor = createActor(
      machineFromJSON(json, {
        evaluators: { ts: evaluator }
      })
    ).start();

    actor.send({ type: 'xstate.route', to: '#blocked' });

    expect(actor.getSnapshot().value).toBe('idle');
  });

  it('should detect an invalid machine', () => {
    const invalidMachineConfig = {
      id: 'something',
      key: 'something',
      type: 'invalid type',
      states: {}
    };

    validate(invalidMachineConfig);
    expect(validate.errors).not.toBeNull();
  });

  it('should not double-serialize invoke transitions', () => {
    const machine = machineFromJSON(
      {
        initial: 'active',
        states: {
          active: {
            id: 'active',
            invoke: {
              src: 'someSrc',
              onDone: { target: 'foo' },
              onError: { target: 'bar' }
            },
            on: {
              EVENT: { target: 'foo' }
            }
          },
          foo: {},
          bar: {}
        }
      },
      {
        actors: {
          someSrc: createAsyncLogic({
            run: () => new Promise(() => {})
          })
        }
      }
    );

    const machineJSON = JSON.stringify(machineToJSON(machine));

    const machineObject = JSON.parse(machineJSON);

    const revivedMachine = machineFromJSON(machineObject, {
      actors: {
        someSrc: createAsyncLogic({
          run: () => new Promise(() => {})
        })
      }
    });

    // Invoke transitions stay on the invoke definition — not duplicated
    // into the `on` map.
    expect(machineObject.states.active.on).toMatchInlineSnapshot(`
      {
        "EVENT": {
          "target": "foo",
        },
      }
    `);
    expect(machineObject.states.active.invoke).toMatchInlineSnapshot(`
      {
        "onDone": {
          "target": "foo",
        },
        "onError": {
          "target": "bar",
        },
        "src": "someSrc",
      }
    `);

    // A second round-trip is byte-stable.
    expect(JSON.stringify(machineToJSON(revivedMachine))).toBe(machineJSON);

    const transitions = [
      ...revivedMachine.states.active.transitions.values()
    ].flat();
    expect(transitions.filter((t) => t.eventType === 'EVENT')).toHaveLength(1);
    expect(
      transitions.some(
        (t) =>
          t.eventType === 'xstate.done.actor' &&
          t.matches?.actorId === 'active:0'
      )
    ).toBe(true);
    expect(
      transitions.some(
        (t) =>
          t.eventType === 'xstate.error.actor' &&
          t.matches?.actorId === 'active:0'
      )
    ).toBe(true);
  });

  it('round-trips transition payload matches', () => {
    const machine = machineFromJSON({
      initial: 'pending',
      states: {
        pending: {
          on: {
            result: [
              { matches: { actorId: 'first' }, target: 'first' },
              { matches: { actorId: 'second' }, target: 'second' }
            ]
          }
        },
        first: {},
        second: {}
      }
    });
    const revived = machineFromJSON(
      JSON.parse(JSON.stringify(machineToJSON(machine)))
    );
    const actor = createActor(revived).start();

    actor.send({ type: 'result', actorId: 'second' });

    expect(actor.getSnapshot().value).toBe('second');
  });

  it('revives delayed transitions from JSON', () => {
    const clock = new SimulatedClock();
    const actor = createActor(
      machineFromJSON({
        initial: 'waiting',
        states: {
          waiting: {
            after: {
              10: { target: 'done' }
            }
          },
          done: {}
        }
      }),
      { clock }
    ).start();

    clock.increment(9);
    expect(actor.getSnapshot().value).toBe('waiting');
    clock.increment(1);
    expect(actor.getSnapshot().value).toBe('done');
  });

  it('revives state timeouts from JSON', () => {
    const clock = new SimulatedClock();
    const actor = createActor(
      machineFromJSON({
        initial: 'waiting',
        states: {
          waiting: {
            timeout: 10,
            onTimeout: { target: 'timedOut' }
          },
          timedOut: {}
        }
      }),
      { clock }
    ).start();

    clock.increment(10);
    expect(actor.getSnapshot().value).toBe('timedOut');
  });

  it('revives state tags and final output from JSON', () => {
    const actor = createActor(
      machineFromJSON({
        initial: 'pending',
        output: { ok: true },
        states: {
          pending: {
            on: { ACTIVATE: { target: 'active' } }
          },
          active: {
            tags: ['complete'],
            on: { FINISH: { target: 'done' } }
          },
          done: {
            type: 'final'
          }
        }
      })
    ).start();

    actor.send({ type: 'ACTIVATE' });
    expect(actor.getSnapshot().hasTag('complete')).toBe(true);
    actor.send({ type: 'FINISH' });
    expect(actor.getSnapshot().output).toEqual({ ok: true });
  });

  it('revives invoke input, completion transitions, and source maps', async () => {
    let receivedInput: unknown;
    const worker = createAsyncLogic<number, { count: number }>({
      run: async ({ input }) => {
        receivedInput = input;
        return input.count;
      }
    });

    const actor = createActor(
      machineFromJSON(
        {
          initial: 'loading',
          states: {
            loading: {
              invoke: {
                src: 'worker',
                input: { count: 42 },
                onDone: {
                  target: 'done'
                }
              }
            },
            done: {}
          }
        },
        {
          actors: { worker }
        }
      )
    ).start();

    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('done');
    });
    expect(receivedInput).toEqual({ count: 42 });
  });

  it('revives invoke source refs when actor sources are provided', async () => {
    const worker = createAsyncLogic({
      run: async () => 42
    });

    const actor = createActor(
      machineFromJSON(
        {
          initial: 'loading',
          states: {
            loading: {
              invoke: {
                src: 'worker',
                onDone: { target: 'done' }
              }
            },
            done: {}
          }
        },
        { actors: { worker } }
      )
    ).start();

    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('done');
    });
  });

  it('rejects missing action sources', () => {
    expect(() =>
      machineFromJSON({
        entry: [{ type: 'track' }]
      })
    ).toThrow('Missing action source "track"');
  });

  it('rejects initial states that do not exist', () => {
    expect(() =>
      machineFromJSON({
        initial: 'strat',
        states: { start: {} }
      })
    ).toThrow('Invalid initial state at $.initial');

    expect(() =>
      machineFromJSON({
        initial: 'start',
        states: {
          start: {},
          details: { initial: 'nmae', states: { name: {} } }
        }
      })
    ).toThrow('Invalid initial state at $.states.details.initial');
  });

  it('rejects missing guard sources', () => {
    expect(() =>
      machineFromJSON({
        initial: 'idle',
        states: {
          idle: {
            on: {
              GO: {
                target: 'done',
                guard: { type: 'ready' }
              }
            }
          },
          done: {}
        }
      })
    ).toThrow('Missing guard source "ready"');
  });

  it('does not resolve sources from Object.prototype', () => {
    for (const name of ['toString', 'constructor', 'hasOwnProperty']) {
      const guarded = {
        initial: 'idle',
        states: {
          idle: { on: { GO: { target: 'done', guard: { type: name } } } },
          done: {}
        }
      };
      expect(() => machineFromJSON(guarded)).toThrow(
        `Missing guard source "${name}"`
      );
      expect(() => machineFromJSON({ ...guarded, guards: {} })).toThrow(
        `Missing guard source "${name}"`
      );
      expect(() => machineFromJSON({ entry: [{ type: name }] })).toThrow(
        `Missing action source "${name}"`
      );
      expect(() =>
        machineFromJSON({ actions: {}, entry: [{ type: name }] })
      ).toThrow(`Missing action source "${name}"`);
      expect(() =>
        machineFromJSON({
          initial: 'idle',
          states: { idle: { invoke: { src: name } } }
        })
      ).toThrow(`Missing actor source "${name}"`);
      expect(() =>
        machineFromJSON({
          initial: 'idle',
          states: {
            idle: { after: { [name]: { target: 'done' } } },
            done: {}
          }
        })
      ).toThrow(`Missing delay source "${name}"`);
      expect(() =>
        machineFromJSON({
          '@exprLang': name,
          context: { count: { '@expr': 'input.count' } }
        })
      ).toThrow(`Missing evaluator for @lang '${name}' at $.context.count`);
    }
  });

  it('rejects an unknown key on a state node', () => {
    const json = {
      initial: 'idle',
      states: {
        idle: { whatever: 'xyz' },
        done: {}
      }
    };

    // machine.schema.json leaves state nodes open (additionalProperties: true),
    // so it does not catch this; machineFromJSON must.
    expectSchemaValid(json);
    expect(() => machineFromJSON(json as any)).toThrow(
      'Unknown key "whatever" at $.states.idle'
    );
  });

  it('rejects an unknown key on a transition object', () => {
    const json = {
      initial: 'idle',
      states: {
        idle: { on: { GO: { target: 'done', bogusKey: true } } },
        done: {}
      }
    };

    expectSchemaInvalid(json);
    expect(() => machineFromJSON(json as any)).toThrow(
      'Unknown key "bogusKey" at $.states.idle.on.GO'
    );
  });

  it('rejects a misspelled "guard" key on a transition object instead of silently dropping the guard', () => {
    const json = {
      initial: 'idle',
      states: {
        idle: { on: { GO: { target: 'done', gaurd: { type: 'ready' } } } },
        done: {}
      }
    };

    expectSchemaInvalid(json);
    expect(() => machineFromJSON(json as any)).toThrow(
      'Unknown key "gaurd" at $.states.idle.on.GO'
    );
  });

  it('revives serialized numeric delays from root delay maps', () => {
    const clock = new SimulatedClock();
    const actor = createActor(
      machineFromJSON({
        delays: {
          short: 10
        },
        initial: 'waiting',
        states: {
          waiting: {
            after: {
              short: { target: 'done' }
            }
          },
          done: {}
        }
      }),
      { clock }
    ).start();

    clock.increment(9);
    expect(actor.getSnapshot().value).toBe('waiting');
    clock.increment(1);
    expect(actor.getSnapshot().value).toBe('done');
  });

  it('revives invoke registryKey from JSON', () => {
    const worker = createAsyncLogic({
      run: () => new Promise(() => {})
    });

    const actor = createActor(
      machineFromJSON(
        {
          initial: 'loading',
          states: {
            loading: {
              invoke: {
                src: 'worker',
                registryKey: 'workerSystem'
              }
            }
          }
        },
        { actors: { worker } }
      )
    ).start();

    expect(actor.system.get('workerSystem')).toBeDefined();
  });

  it('revives invoke onSnapshot from JSON', async () => {
    const subject = new BehaviorSubject(0);
    const worker = createObservableLogic(() => subject);
    const actor = createActor(
      machineFromJSON(
        {
          initial: 'watching',
          states: {
            watching: {
              invoke: {
                src: 'worker',
                onSnapshot: { target: 'seen' }
              }
            },
            seen: {}
          }
        },
        { actors: { worker } }
      )
    ).start();

    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('seen');
    });
  });

  it('revives transition input from JSON', () => {
    const actor = createActor(
      machineFromJSON({
        initial: 'idle',
        states: {
          idle: {
            on: {
              GO: {
                target: 'active',
                input: 42
              }
            }
          },
          active: {
            id: 'active'
          }
        }
      })
    ).start();

    actor.send({ type: 'GO' });

    expect((actor.getSnapshot() as any)._stateInputs.active).toBe(42);
  });

  it('revives invoke timeouts from JSON', () => {
    const clock = new SimulatedClock();
    const worker = createAsyncLogic({
      run: () => new Promise(() => {})
    });

    const actor = createActor(
      machineFromJSON(
        {
          initial: 'loading',
          states: {
            loading: {
              invoke: {
                src: 'worker',
                timeout: 10,
                onTimeout: { target: 'timedOut' }
              }
            },
            timedOut: {}
          }
        },
        { actors: { worker } }
      ),
      { clock }
    ).start();

    clock.increment(10);
    expect(actor.getSnapshot().value).toBe('timedOut');
  });

  it('rejects missing evaluators for expressions', () => {
    expect(() =>
      machineFromJSON({
        '@exprLang': 'js',
        context: {
          count: { '@expr': 'input.count' }
        }
      })
    ).toThrow("Missing evaluator for @lang 'js' at $.context.count");
  });

  it('rejects expressions without a top-level or local language', () => {
    expect(() =>
      machineFromJSON({
        context: {
          count: { '@expr': 'input.count' }
        }
      })
    ).toThrow('Missing @exprLang for expression at $.context.count');
  });

  it('uses local expression language overrides and passes evaluator metadata', () => {
    const calls: any[] = [];
    const actor = createActor(
      machineFromJSON(
        {
          '@exprLang': 'js',
          context: {
            count: { '@expr': 'input.count', '@lang': 'other' }
          }
        },
        {
          evaluators: {
            js: () => {
              throw new Error('default evaluator should not be used');
            },
            other: (args) => {
              calls.push(args);
              return (args.scope.input as any).count;
            }
          }
        }
      ),
      { input: { count: 7 } }
    ).start();

    expect(actor.getSnapshot().context).toEqual({ count: 7 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual(
      expect.objectContaining({
        source: 'input.count',
        kind: 'expr',
        slot: 'context',
        path: '$.context.count'
      })
    );
    expect(calls[0].scope.input).toEqual({ count: 7 });
  });

  it('passes the JSON location of nested expressions to the evaluator, not a slot placeholder', () => {
    const paths: Record<string, string> = {};
    const evaluator = ({ source, scope, path }: any) => {
      paths[source] = path;
      return Function('scope', `with (scope) { return (${source}); }`)(scope);
    };
    const actor = createActor(
      machineFromJSON(
        {
          '@exprLang': 'js',
          initial: 'outer',
          states: {
            outer: {
              initial: 'inner',
              states: {
                inner: {
                  entry: [{ '@expr': '"entered"' }],
                  on: {
                    next: { guard: { '@expr': 'true' }, target: '#done' }
                  }
                }
              }
            },
            done: { id: 'done', type: 'final' }
          }
        },
        { evaluators: { js: evaluator } }
      )
    ).start();
    actor.send({ type: 'next' });

    expect(paths['"entered"']).toBe('$.states.outer.states.inner.entry[0]');
    expect(paths['true']).toBe('$.states.outer.states.inner.on.next.guard');
  });

  it('resolves expressions in delays and state timeouts', () => {
    const clock = new SimulatedClock();
    const actor = createActor(
      machineFromJSON(
        {
          '@exprLang': 'js',
          context: {
            afterMs: 10,
            timeoutMs: 20
          },
          delays: {
            short: { duration: { '@expr': 'context.afterMs' } }
          },
          initial: 'waiting',
          states: {
            waiting: {
              after: {
                short: { target: 'timed' }
              }
            },
            timed: {
              timeout: { '@expr': 'context.timeoutMs' },
              onTimeout: { target: 'done' }
            },
            done: {}
          }
        },
        { evaluators: { js: jsEvaluator } }
      ),
      { clock }
    ).start();

    clock.increment(9);
    expect(actor.getSnapshot().value).toBe('waiting');
    clock.increment(1);
    expect(actor.getSnapshot().value).toBe('timed');
    clock.increment(19);
    expect(actor.getSnapshot().value).toBe('timed');
    clock.increment(1);
    expect(actor.getSnapshot().value).toBe('done');
  });

  it('resolves expressions in invoke timeout and invoke input', () => {
    const clock = new SimulatedClock();
    let receivedInput: unknown;
    const worker = createAsyncLogic({
      run: ({ input }) => {
        receivedInput = input;
        return new Promise(() => {});
      }
    });

    const actor = createActor(
      machineFromJSON(
        {
          '@exprLang': 'js',
          context: {
            value: 42,
            timeoutMs: 10
          },
          initial: 'loading',
          states: {
            loading: {
              invoke: {
                src: 'worker',
                input: {
                  value: { '@expr': 'context.value' }
                },
                timeout: { '@expr': 'context.timeoutMs' },
                onTimeout: { target: 'timedOut' }
              }
            },
            timedOut: {}
          }
        },
        {
          actors: { worker },
          evaluators: { js: jsEvaluator }
        }
      ),
      { clock }
    ).start();

    expect(receivedInput).toEqual({ value: 42 });
    clock.increment(10);
    expect(actor.getSnapshot().value).toBe('timedOut');
  });

  it('resolves expressions in transition input and final output', () => {
    const actor = createActor(
      machineFromJSON(
        {
          '@exprLang': 'js',
          context: {
            count: 2
          },
          output: { '@expr': 'context.count * 2' },
          initial: 'idle',
          states: {
            idle: {
              on: {
                GO: {
                  target: 'done',
                  input: { '@expr': 'context.count + event.by' }
                }
              }
            },
            done: {
              id: 'done',
              type: 'final'
            }
          }
        },
        { evaluators: { js: jsEvaluator } }
      )
    ).start();

    actor.send({ type: 'GO', by: 3 });

    expect((actor.getSnapshot() as any)._stateInputs.done).toBe(5);
    expect(actor.getSnapshot().output).toBe(4);
  });

  it('resolves expressions nested in final output', () => {
    const actor = createActor(
      machineFromJSON(
        {
          '@exprLang': 'js',
          context: {
            count: 2
          },
          initial: 'idle',
          states: {
            idle: {
              on: {
                GO: { target: 'done' }
              }
            },
            done: {
              type: 'final',
              output: {
                total: { '@expr': 'context.count * 2' },
                items: [{ '@expr': 'context.count' }, 'static']
              }
            }
          }
        },
        { evaluators: { js: jsEvaluator } }
      )
    ).start();

    actor.send({ type: 'GO' });

    expect(actor.getSnapshot().output).toEqual({
      total: 4,
      items: [2, 'static']
    });
  });

  it('resolves final output expressions with state input', () => {
    const actor = createActor(
      machineFromJSON(
        {
          '@exprLang': 'js',
          initial: 'idle',
          states: {
            idle: {
              on: {
                GO: {
                  target: 'done',
                  input: { userId: 'u1' }
                }
              }
            },
            done: {
              id: 'done',
              type: 'final',
              output: {
                direct: { '@expr': 'input.userId' },
                nested: { user: { '@expr': 'input.userId' } }
              }
            }
          }
        },
        { evaluators: { js: jsEvaluator } }
      )
    ).start();

    actor.send({ type: 'GO' });

    expect(actor.getSnapshot().output).toEqual({
      direct: 'u1',
      nested: { user: 'u1' }
    });
  });

  it('revives serializable choice states and expression values', () => {
    const evaluator = ({ source, scope }: any) =>
      Function('scope', `with (scope) { return (${source}); }`)(scope);
    const actor = createActor(
      machineFromJSON(
        {
          '@exprLang': 'js',
          context: {
            tier: { '@expr': 'input.tier' },
            count: 0
          },
          initial: 'routing',
          states: {
            routing: {
              type: 'choice',
              choice: [
                {
                  when: { '@expr': 'context.tier === "vip"' },
                  target: 'vip',
                  context: {
                    count: { '@expr': 'context.count + 1' }
                  }
                },
                { target: 'standard' }
              ]
            },
            vip: {},
            standard: {}
          }
        },
        {
          evaluators: {
            js: evaluator
          }
        }
      ),
      { input: { tier: 'vip' } }
    ).start();

    expect(actor.getSnapshot().value).toBe('vip');
    expect(actor.getSnapshot().context).toEqual({
      tier: 'vip',
      count: 1
    });
  });

  it('rejects choice fallback branches before the last branch', () => {
    expect(() =>
      machineFromJSON({
        initial: 'routing',
        states: {
          routing: {
            type: 'choice',
            choice: [
              { target: 'standard' },
              { when: { '@expr': 'true', '@lang': 'js' }, target: 'vip' }
            ]
          },
          standard: {},
          vip: {}
        }
      })
    ).toThrow(
      'Choice fallback branch at $.states.routing.choice[0] must be last.'
    );
  });

  it('errors when a choice state has no matching branch', () => {
    const actor = createActor(
      machineFromJSON(
        {
          '@exprLang': 'js',
          initial: 'routing',
          states: {
            routing: {
              type: 'choice',
              choice: [{ when: { '@expr': 'false' }, target: 'done' }]
            },
            done: {}
          }
        },
        { evaluators: { js: jsEvaluator } }
      )
    );
    actor.subscribe({ error: () => {} });

    actor.start();

    expect(actor.getSnapshot().status).toBe('error');
    expect((actor.getSnapshot() as any).error.message).toBe(
      'Choice state at $.states.routing.choice did not match any branch.'
    );
  });

  it('runs declarative named actions with expression params', () => {
    const evaluator = ({ source, scope }: any) =>
      Function('scope', `with (scope) { return (${source}); }`)(scope);
    const actor = createActor(
      machineFromJSON(
        {
          '@exprLang': 'js',
          context: {
            count: 0
          },
          actions: {
            setCount: {
              type: '@xstate.assign',
              context: {
                count: { '@expr': 'params.value' }
              }
            }
          },
          entry: [{ type: 'setCount', params: { value: 2 } }]
        },
        {
          evaluators: {
            js: evaluator
          }
        }
      )
    ).start();

    expect(actor.getSnapshot().context).toEqual({
      count: 2
    });
  });

  it('runs declarative named action arrays', () => {
    const actor = createActor(
      machineFromJSON({
        context: {
          count: 0
        },
        actions: {
          incTwice: [
            {
              type: '@xstate.assign',
              context: { count: 1 }
            },
            {
              type: '@xstate.assign',
              context: { count: 2 }
            }
          ]
        },
        entry: [{ type: 'incTwice' }]
      })
    ).start();

    expect(actor.getSnapshot().context).toEqual({ count: 2 });
  });

  it('lets each action in a list read the context written by earlier actions', () => {
    const seen: number[] = [];
    const inc = {
      type: '@xstate.assign',
      context: { count: { '@expr': 'context.count + 1' } }
    } as const;
    const counted = { type: 'COUNTED', count: { '@expr': 'context.count' } };
    const actor = createActor(
      machineFromJSON(
        {
          '@exprLang': 'js',
          context: { count: 0, double: 0 },
          actions: { incTwice: [inc, inc] },
          entry: [
            inc,
            { type: 'incTwice' },
            { '@expr': '({ context: { double: context.count * 2 } })' },
            { type: 'track', params: { count: { '@expr': 'context.count' } } },
            { type: '@xstate.raise', event: counted }
          ],
          on: {
            COUNTED: {
              actions: [
                { type: 'track', params: { count: { '@expr': 'event.count' } } }
              ]
            }
          }
        },
        {
          evaluators: { js: jsEvaluator },
          actions: {
            track: (params: { count: number }) => {
              seen.push(params.count);
            }
          }
        }
      )
    ).start();

    expect(actor.getSnapshot().context).toEqual({ count: 3, double: 6 });
    expect(seen).toEqual([3, 3]);
  });

  it('preserves exit context when a transition assigns context', () => {
    const actor = createActor(
      machineFromJSON({
        context: { exited: false, transitioned: false },
        initial: 'active',
        states: {
          active: {
            exit: [{ type: '@xstate.assign', context: { exited: true } }],
            on: {
              NEXT: {
                target: 'done',
                actions: [
                  { type: '@xstate.assign', context: { transitioned: true } }
                ]
              }
            }
          },
          done: {}
        }
      })
    ).start();

    actor.send({ type: 'NEXT' });

    expect(actor.getSnapshot().context).toEqual({
      exited: true,
      transitioned: true
    });
  });

  it('preserves context assigned by transitions in parallel regions', () => {
    const actor = createActor(
      machineFromJSON({
        type: 'parallel',
        context: { left: false, right: false },
        states: {
          left: {
            on: {
              UPDATE: {
                actions: [{ type: '@xstate.assign', context: { left: true } }]
              }
            }
          },
          right: {
            on: {
              UPDATE: {
                actions: [{ type: '@xstate.assign', context: { right: true } }]
              }
            }
          }
        }
      })
    ).start();

    actor.send({ type: 'UPDATE' });

    expect(actor.getSnapshot().context).toEqual({ left: true, right: true });
  });

  it('composes explicit transition context with ordered action writes', () => {
    const actor = createActor(
      machineFromJSON(
        {
          '@exprLang': 'js',
          context: { exited: false, count: 0 },
          actions: {
            double: {
              type: '@xstate.assign',
              context: { count: { '@expr': 'context.count * 2' } }
            }
          },
          initial: 'active',
          states: {
            active: {
              exit: [{ type: '@xstate.assign', context: { exited: true } }],
              on: {
                NEXT: {
                  target: 'done',
                  context: { count: 2, explicit: true },
                  actions: [
                    {
                      type: '@xstate.assign',
                      context: {
                        count: { '@expr': 'context.count + 1' },
                        direct: true
                      }
                    },
                    { type: 'double' },
                    {
                      '@expr':
                        '({ context: { count: context.count + 1, evaluated: context.direct } })'
                    }
                  ]
                }
              }
            },
            done: {}
          }
        },
        { evaluators: { js: jsEvaluator } }
      )
    ).start();

    actor.send({ type: 'NEXT' });

    expect(actor.getSnapshot().context).toEqual({
      exited: true,
      count: 7,
      explicit: true,
      direct: true,
      evaluated: true
    });
  });

  it('rejects circular declarative named actions', () => {
    expect(() =>
      machineFromJSON({
        actions: {
          a: { type: 'b' },
          b: { type: 'a' }
        },
        entry: [{ type: 'a' }]
      })
    ).toThrow('Circular action reference: a -> b -> a');
  });

  it('rejects circular declarative named guards', () => {
    expect(() =>
      machineFromJSON({
        guards: {
          a: { when: { type: 'b' } },
          b: { when: { type: 'a' } }
        },
        initial: 'idle',
        states: {
          idle: { on: { GO: { guard: { type: 'a' }, target: 'done' } } },
          done: {}
        }
      })
    ).toThrow('Circular guard reference: a -> b -> a');

    expect(() =>
      machineFromJSON({
        guards: {
          a: { when: { type: 'a' } }
        }
      })
    ).toThrow('Circular guard reference: a -> a');

    expect(() =>
      machineFromJSON({
        guards: {
          a: {
            when: { type: '@xstate.not', params: { guard: { type: 'a' } } }
          }
        }
      })
    ).toThrow('Circular guard reference: a -> a');
  });

  it('rejects missing guard sources inside @xstate.not', () => {
    const createWithGuard = (guard: any) =>
      machineFromJSON(
        {
          initial: 'idle',
          states: {
            idle: { on: { GO: { guard, target: 'done' } } },
            done: {}
          }
        },
        { guards: { ready: () => true } }
      );

    expect(() =>
      createWithGuard({
        type: '@xstate.not',
        params: {
          guard: { type: '@xstate.not', params: { guard: { type: 'raedy' } } }
        }
      })
    ).toThrow('Missing guard source "raedy"');
    expect(() => createWithGuard({ type: '@xstate.not' })).toThrow(
      'Missing guard at $.states.idle.on.GO.guard.params.guard'
    );
  });

  it('negates declarative named guards and expressions with @xstate.not', () => {
    const createWithGuard = (guard: any) =>
      machineFromJSON(
        {
          '@exprLang': 'js',
          context: { ready: false },
          guards: {
            isReady: { when: { '@expr': 'context.ready' } }
          },
          initial: 'idle',
          states: {
            idle: { on: { GO: { guard, target: 'done' } } },
            done: {}
          }
        },
        { evaluators: { js: jsEvaluator } }
      );

    for (const inner of [{ type: 'isReady' }, { '@expr': 'context.ready' }]) {
      const actor = createActor(
        createWithGuard({ type: '@xstate.not', params: { guard: inner } })
      ).start();
      actor.send({ type: 'GO' });
      expect(actor.getSnapshot().value).toBe('done');
    }
  });

  it('rejects @xstate.stateIn references to unknown state IDs', () => {
    const createWithStateId = (stateId?: string) =>
      machineFromJSON({
        id: 'm',
        initial: 'idle',
        states: {
          idle: {
            on: {
              GO: {
                guard: { type: '@xstate.stateIn', params: { stateId } },
                target: 'done'
              }
            }
          },
          done: {}
        }
      });

    expect(() => createWithStateId('#idle')).toThrow(
      'Unknown state ID "#idle" at $.states.idle.on.GO.guard.params.stateId'
    );
    expect(() => createWithStateId()).toThrow(
      'Missing state ID at $.states.idle.on.GO.guard.params.stateId'
    );

    const actor = createActor(createWithStateId('#m.idle')).start();
    actor.send({ type: 'GO' });
    expect(actor.getSnapshot().value).toBe('done');
  });

  it('runs declarative named guards', () => {
    const evaluator = ({ source, scope }: any) =>
      Function('scope', `with (scope) { return (${source}); }`)(scope);
    const actor = createActor(
      machineFromJSON(
        {
          '@exprLang': 'js',
          context: {
            ready: true
          },
          guards: {
            isReady: {
              when: { '@expr': 'context.ready' }
            }
          },
          initial: 'idle',
          states: {
            idle: {
              on: {
                GO: { guard: { type: 'isReady' }, target: 'done' }
              }
            },
            done: {}
          }
        },
        {
          evaluators: {
            js: evaluator
          }
        }
      )
    ).start();

    actor.send({ type: 'GO' });

    expect(actor.getSnapshot().value).toBe('done');
  });

  it('validates JSON Schema-shaped action, guard, actor, and rejection schemas', () => {
    expectSchemaValid({
      schemas: {
        rejections: {
          blocked: {
            type: 'object',
            properties: { count: { type: 'number' } }
          }
        },
        actions: {
          track: {
            params: {
              type: 'object',
              properties: {
                key: { type: 'string' }
              },
              required: ['key']
            }
          }
        },
        guards: {
          allowed: {
            params: {
              type: 'object',
              properties: {
                role: { type: 'string' }
              }
            }
          }
        },
        actors: {
          worker: {
            input: {
              type: 'object',
              properties: {
                id: { type: 'string' }
              }
            },
            output: {
              type: 'object',
              properties: {
                ok: { type: 'boolean' }
              }
            },
            emitted: {
              PROGRESS: {
                type: 'object',
                properties: {
                  percent: { type: 'number' }
                }
              }
            }
          }
        }
      }
    });
  });

  it('rejects invalid serializable machine schema shapes', () => {
    expectSchemaInvalid({ schemas: { rejections: { blocked: 42 } } });
    expectSchemaInvalid({
      schemas: {
        rejections: {
          blocked: {
            type: 'object',
            properties: { type: { type: 'string' } }
          }
        }
      }
    });

    expectSchemaInvalid({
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
    });

    expectSchemaInvalid({
      initial: 'on',
      states: {
        on: {
          initial: 'active',
          states: {
            active: {},
            history: { type: 'history', target: [] }
          }
        }
      }
    });

    expectSchemaInvalid({
      initial: 'routing',
      states: {
        routing: {
          type: 'choice',
          choice: [
            {
              target: 'done',
              actions: []
            }
          ]
        },
        done: {}
      }
    });

    expectSchemaInvalid({
      actions: {
        track: {
          params: {}
        }
      }
    });

    expectSchemaInvalid({
      guards: {
        ready: {
          '@expr': 'true'
        }
      }
    });

    expectSchemaInvalid({
      schemas: {
        actions: {
          track: {}
        }
      }
    });

    expectSchemaInvalid({
      schemas: {
        actors: {
          worker: {
            schemas: {}
          }
        }
      }
    });
  });

  it('rejects event and emitted payload schemas that redeclare event type', () => {
    expectSchemaValid({
      schemas: {
        events: {
          SUBMIT: {
            type: 'object',
            properties: {
              value: { type: 'string' }
            }
          }
        },
        emitted: {
          TRACKED: {
            type: 'object',
            properties: {
              key: { type: 'string' }
            }
          }
        }
      }
    });

    expectSchemaInvalid({
      schemas: {
        events: {
          SUBMIT: {
            type: 'object',
            properties: {
              type: { const: 'SUBMIT' },
              value: { type: 'string' }
            }
          }
        }
      }
    });

    expectSchemaInvalid({
      schemas: {
        actors: {
          worker: {
            emitted: {
              PROGRESS: {
                type: 'object',
                properties: {
                  type: { const: 'PROGRESS' },
                  percent: { type: 'number' }
                }
              }
            }
          }
        }
      }
    });
  });

  it('validates revived machines against runtime schemas from sources', () => {
    const json: MachineJSON = {
      '@exprLang': 'js',
      context: { email: '' },
      schemas: {
        events: {
          'email.change': {
            type: 'object',
            properties: { value: { type: 'string' } }
          }
        }
      },
      initial: 'editing',
      states: {
        editing: {
          on: {
            'email.change': {
              context: { email: { '@expr': 'event.value' } }
            }
          }
        }
      }
    };
    const machine = machineFromJSON(json, {
      evaluators: { js: jsEvaluator },
      schemas: {
        events: { 'email.change': z.object({ value: z.string() }) }
      },
      validator: standardSchemaValidator()
    });
    const rejections: EventRejection[] = [];
    const actor = createActor(machine.provide({}), {
      onRejectedEvent: (rejection) => rejections.push(rejection)
    }).start();

    actor.send({ type: 'email.change', value: 12345 });

    expect(actor.getSnapshot().context).toEqual({ email: '' });
    expect(rejections.map((rejection) => rejection.reason)).toEqual([
      'invalidEvent'
    ]);

    actor.send({ type: 'email.change', value: 'a@b.c' });

    expect(actor.getSnapshot().context).toEqual({ email: 'a@b.c' });
    // runtime schemas are not part of the definition
    expect(machineToJSON(machine)).toEqual(json);
  });
});

describe('context keys', () => {
  it('keeps a context key named __proto__', () => {
    const json = JSON.parse(
      '{"initial":"a","context":{"__proto__":1,"k":3},"states":{"a":{}}}'
    );

    const context = createActor(machineFromJSON(json)).start().getSnapshot()
      .context as Record<string, unknown>;

    expect(Object.keys(context)).toEqual(['__proto__', 'k']);
    expect(Object.getPrototypeOf(context)).toBe(Object.prototype);
  });

  it('keeps a __proto__ key assigned by @xstate.assign', () => {
    const json = JSON.parse(
      '{"initial":"a","context":{"k":1},"states":{"a":{"on":{"go":{"actions":[{"type":"@xstate.assign","context":{"__proto__":{"x":1},"k":2}}]}}}}}'
    );
    const actor = createActor(machineFromJSON(json)).start();

    actor.send({ type: 'go' });
    const context = actor.getSnapshot().context as Record<string, unknown>;

    expect(Object.keys(context)).toEqual(['k', '__proto__']);
    expect(Object.getPrototypeOf(context)).toBe(Object.prototype);
  });
});

describe('reserved source names', () => {
  it.each(['@xstate.raise', 'xstate.raise'])(
    "rejects provided source name '%s'",
    (name) => {
      expect(() =>
        machineFromJSON({
          initial: 'a',
          states: { a: {} }
        } as any).provide({
          actions: { [name]: () => {} } as any
        })
      ).toThrow(
        `Invalid actions name '${name}': the 'xstate.' and '@xstate.' prefixes are reserved`
      );
    }
  );

  it.each([
    ['actions', { 'xstate.track': { type: '@xstate.log' } }],
    ['guards', { '@xstate.not': { when: { type: 'ok' } } }],
    ['delays', { 'xstate.slow': 1000 }]
  ] as const)('rejects reserved %s names in the JSON', (kind, definitions) => {
    expect(() =>
      machineFromJSON(
        { initial: 'a', states: { a: {} }, [kind]: definitions } as any,
        { guards: { ok: () => true } }
      )
    ).toThrow(
      `Invalid ${kind} name '${Object.keys(definitions)[0]}': the 'xstate.' and '@xstate.' prefixes are reserved`
    );
  });
});

it('rejects string transition targets', () => {
  const json = {
    initial: 'green',
    states: {
      green: { on: { TIMER: 'yellow' } },
      yellow: {}
    }
  };

  expectSchemaInvalid(json);
  expect(() => machineFromJSON(json as any)).toThrow(
    'Invalid transition at $.states.green.on.TIMER: use { "target": "yellow" } instead of a string'
  );
});

it('rejects circular declarative named guards', () => {
  expect(() =>
    machineFromJSON({
      guards: {
        a: { when: { type: 'b' } },
        b: { when: { type: 'a' } }
      },
      initial: 'idle',
      states: {
        idle: { on: { GO: { guard: { type: 'a' }, target: 'done' } } },
        done: {}
      }
    })
  ).toThrow('Circular guard reference: a -> b -> a');

  expect(() =>
    machineFromJSON({
      guards: {
        a: { when: { type: 'a' } }
      }
    })
  ).toThrow('Circular guard reference: a -> a');
});
