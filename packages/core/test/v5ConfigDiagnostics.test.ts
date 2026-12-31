import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createActor,
  createMachine,
  machineFromJSON,
  StateMachine,
  setup
} from '../src/index.ts';

const warnSpy = () => vi.spyOn(console, 'warn').mockImplementation(() => {});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('v5 config diagnostics', () => {
  it('throws on `cond`', () => {
    expect(() =>
      createMachine({
        initial: 'a',
        states: {
          a: { on: { go: { target: 'b', cond: () => false } } },
          b: {}
        }
      } as any)
    ).toThrowError(
      'Transition "go" in state "a" uses "cond", which was removed. Use an inline transition function instead'
    );
  });

  it('throws on `cond` through setup().createMachine', () => {
    expect(() =>
      setup({}).createMachine({
        initial: 'a',
        states: {
          a: { on: { go: { target: 'b', cond: () => false } } },
          b: {}
        }
      } as any)
    ).toThrowError('uses "cond", which was removed');
  });

  it('throws on an object-form `guard` with a function value', () => {
    expect(() =>
      createMachine({
        id: 'm',
        initial: 'a',
        states: {
          a: { always: { target: 'b', guard: () => false } },
          b: {}
        }
      } as any)
    ).toThrowError(
      'Transition "always" in state "m.a" uses an object-form "guard", which was removed.'
    );
  });

  it('throws on an object-form `guard` with a string value', () => {
    expect(() =>
      createMachine({
        guards: { isReady: () => true },
        initial: 'a',
        states: {
          a: { on: { go: [{ target: 'b', guard: 'isReady' }] } },
          b: {}
        }
      } as any)
    ).toThrowError('uses an object-form "guard"');
  });

  it('throws on transitions nested in `invoke`', () => {
    expect(() =>
      createMachine({
        initial: 'a',
        states: {
          a: {
            invoke: {
              src: 'child',
              onDone: { target: 'b', cond: () => true }
            }
          },
          b: {}
        }
      } as any)
    ).toThrowError('Transition "invoke.onDone" in state "a" uses "cond"');
  });

  it('throws on a string `entry`', () => {
    expect(() =>
      createMachine({
        actions: { track: () => {} },
        initial: 'a',
        states: { a: { entry: 'track' } }
      } as any)
    ).toThrowError(
      'State "a" has a string ("track") as "entry", which is not supported. Use a single inline function `(args, enq) => { ... }`; call named actions with `enq(actions.name, params)`.'
    );
  });

  it('throws on an array `exit`', () => {
    expect(() =>
      createMachine({
        initial: 'a',
        states: { a: { exit: [() => {}] } }
      } as any)
    ).toThrowError('State "a" has an array as "exit"');
  });

  it('throws on transition `actions`', () => {
    expect(() =>
      createMachine({
        actions: { track: () => {} },
        initial: 'a',
        states: {
          a: { on: { go: { target: 'b', actions: 'track' } } },
          b: {}
        }
      } as any)
    ).toThrowError(
      'Transition "go" in state "a" uses "actions", which was removed.'
    );
  });

  it('throws on `actions` in a root object-form `initial`', () => {
    expect(() =>
      createMachine({
        initial: { target: 'ready', actions: 'initialize' },
        states: { ready: {} }
      } as any)
    ).toThrowError(
      'Initial transition of the root state uses "actions", which was removed.'
    );
  });

  it('throws on `cond` in a nested object-form `initial`', () => {
    expect(() =>
      createMachine({
        initial: 'a',
        states: {
          a: {
            initial: { target: 'x', cond: () => true },
            states: { x: {} }
          }
        }
      } as any)
    ).toThrowError(
      'Initial transition of state "a" uses "cond", which was removed.'
    );
  });

  it('accepts an object-form `initial` with `target` and `input`', () => {
    const warn = warnSpy();
    const machine = createMachine({
      initial: { target: 'ready', input: { n: 1 } },
      states: { ready: {} }
    });
    createActor(machine).start();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['types', 'tsTypes', 'schema'])('throws on `%s`', (key) => {
    expect(() => createMachine({ [key]: {} } as any)).toThrowError(
      /replaced by "schemas"|was removed\. Declare contracts under `schemas`/
    );
  });

  it.each([
    ['services', 'Provide actor logic under "actors"'],
    ['activities', 'Invoke an actor with "invoke" instead'],
    ['devTools', 'Pass the "inspect" option to `createActor(...)`']
  ])('throws on `%s`', (key, replacement) => {
    expect(() => createMachine({ [key]: true } as any)).toThrowError(
      replacement
    );
  });

  it('throws on `activities` in a nested state', () => {
    expect(() =>
      createMachine({
        initial: 'a',
        states: { a: { activities: ['beep'] } }
      } as any)
    ).toThrowError('State "a" uses "activities", which was removed.');
  });

  it.each([
    ['predictableActionArguments', 'removed with no replacement'],
    ['preserveActionOrder', 'removed with no replacement'],
    ['strict', 'removed with no replacement']
  ])('warns on `%s`', (key, replacement) => {
    const warn = warnSpy();
    createMachine({ [key]: true } as any);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain(`"${key}"`);
    expect(warn.mock.calls[0][0]).toContain(replacement);
  });

  it('throws on an unresolvable `#id` target at construction', () => {
    expect(() =>
      createMachine({
        initial: 'a',
        states: { a: { on: { go: { target: '#missing' } } } }
      } as any)
    ).toThrowError('No state has id "missing".');
  });

  it('throws on an unresolvable sibling target at construction', () => {
    expect(() =>
      createMachine({
        initial: 'a',
        states: { a: { on: { go: { target: 'nonexistent' } } } }
      } as any)
    ).toThrowError("Child state 'nonexistent' does not exist");
  });

  it.each(['toString', 'constructor', 'hasOwnProperty'])(
    'throws on a sibling target named after the inherited property %s',
    (name) => {
      expect(() =>
        createMachine({
          initial: 'a',
          states: { a: { on: { go: { target: name } } } }
        } as any)
      ).toThrowError(`Child state '${name}' does not exist`);
    }
  );

  it('throws on a child target named after an inherited property', () => {
    expect(() =>
      createMachine({
        initial: 'a',
        states: { a: { on: { go: { target: '.toString' } } } }
      } as any)
    ).toThrowError("Child state 'toString' does not exist");
  });

  it('throws on suffixed lifecycle event keys', () => {
    expect(() =>
      createMachine({
        initial: 'loading',
        states: {
          loading: { on: { 'xstate.done.actor.job': { target: 'done' } } },
          done: {}
        }
      } as any)
    ).toThrow(
      `Transition "xstate.done.actor.job" in state "loading" never fires: v6 lifecycle event types carry the id in a payload field instead of the type. Key on 'xstate.done.actor' with \`matches: { actorId: 'job' }\`, or use the invoke's "onDone".`
    );
    for (const key of [
      'xstate.error.actor.job',
      'xstate.snapshot.job',
      'xstate.done.state.form',
      'xstate.after.1000.loading'
    ]) {
      expect(() =>
        createMachine({
          on: { [key]: { target: '.a' } },
          initial: 'a',
          states: { a: {} }
        } as any)
      ).toThrow('never fires');
    }
  });

  it('accepts category lifecycle event keys', () => {
    expect(() =>
      createMachine({
        initial: 'a',
        on: {
          'xstate.done.actor': { target: '.a' },
          'xstate.done.actor.*': { target: '.a' },
          'xstate.snapshot.actor': { target: '.a' },
          'xstate.snapshot.actor.*': { target: '.a' },
          'xstate.after': { target: '.a' }
        },
        states: { a: {} }
      } as any)
    ).not.toThrow();
  });

  it('accepts v6 config without diagnostics', () => {
    const warn = warnSpy();
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          entry: () => {},
          on: { go: { target: 'b' }, fn: () => ({ target: 'b' }) }
        },
        b: {}
      }
    });
    createActor(machine).start();
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not diagnose compiled JSON configs', () => {
    const warn = warnSpy();
    const machine = machineFromJSON(
      {
        id: 'compiled',
        initial: 'a',
        states: {
          a: {
            entry: [{ type: 'track' }],
            on: {
              go: [
                {
                  target: 'b',
                  guard: { type: 'isAbove', params: { min: 1 } },
                  actions: [{ type: 'track' }]
                },
                {
                  target: 'c',
                  guard: {
                    type: '@xstate.not',
                    params: { guard: { type: 'isReady' } }
                  }
                }
              ],
              check: {
                target: 'b',
                guard: { type: '@xstate.stateIn', params: { stateId: '#b' } }
              }
            }
          },
          b: { id: 'b' },
          c: {}
        }
      },
      {
        actions: { track: () => {} },
        guards: {
          isAbove: (_: any, params: any) => params.min > 5,
          isReady: () => false
        }
      }
    );
    const actor = createActor(machine).start();
    actor.send({ type: 'go' });
    expect(actor.getSnapshot().value).toBe('c');
    expect(warn).not.toHaveBeenCalled();
  });

  it('throws on removed keys and warns on nothing in production builds', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'production');
    vi.doMock('#is-development', () => ({ default: false }));
    try {
      const warn = warnSpy();
      const { createMachine: prodCreateMachine } =
        await import('../src/createMachine.ts');
      const { createActor: prodCreateActor } =
        await import('../src/createActor.ts');
      expect(() => prodCreateMachine({ types: {} } as any)).toThrowError(
        'XState error E1 ("types")'
      );
      expect(() => prodCreateMachine({ devTools: true } as any)).toThrowError(
        'XState error E1 ("devTools")'
      );
      expect(() =>
        (prodCreateMachine as any)({}, { actions: {} })
      ).toThrowError('XState error E71.');
      expect(() =>
        prodCreateActor(prodCreateMachine({}), { systemId: 'a' } as any)
      ).toThrowError('XState error E8 ("systemId")');
      expect(() =>
        prodCreateMachine({ invoke: { systemId: 'a' } } as any)
      ).toThrowError('XState error E8 ("systemId")');
      expect(() =>
        prodCreateMachine({
          predictableActionArguments: true,
          initial: 'a',
          states: {
            a: { on: { go: { target: 'b' } } },
            b: {}
          }
        } as any)
      ).not.toThrow();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock('#is-development');
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('rejects `cond`, `guard` and `actions` on transition objects at creation in production builds', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'production');
    vi.doMock('#is-development', () => ({ default: false }));
    try {
      const { createMachine: prodCreateMachine } =
        await import('../src/createMachine.ts');
      const { setup: prodSetup } = await import('../src/setup.ts');
      const cases: Array<[stateA: object, message: string]> = [
        [
          { on: { go: { target: 'b', cond: () => false } } },
          'XState error E4 ("go", "a", "cond")'
        ],
        [
          { always: { target: 'b', cond: () => false } },
          'XState error E4 ("always", "a", "cond")'
        ],
        [
          { after: { 1000: { target: 'b', cond: () => false } } },
          'XState error E4 ("after.1000", "a", "cond")'
        ],
        [
          { on: { go: { target: 'b', actions: 'track' } } },
          'XState error E4 ("go", "a", "actions")'
        ],
        [
          { on: { go: { target: 'b', actions: { type: 'track' } } } },
          'XState error E4 ("go", "a", "actions")'
        ],
        [
          { on: { go: { target: 'b', actions: () => {} } } },
          'XState error E4 ("go", "a", "actions")'
        ],
        [
          { on: { go: { target: 'b', guard: 'isReady' } } },
          'XState error E4 ("go", "a", "guard")'
        ],
        [
          { on: { go: { target: 'b', guard: { type: 'isReady' } } } },
          'XState error E4 ("go", "a", "guard")'
        ]
      ];
      for (const [a, message] of cases) {
        const config = {
          actions: { track: () => {} },
          guards: { isReady: () => true },
          initial: 'a',
          states: { a, b: {} }
        } as any;
        expect(() => prodCreateMachine(config)).toThrowError(message);
        expect(() => prodSetup({}).createMachine(config)).toThrowError(message);
      }
    } finally {
      vi.doUnmock('#is-development');
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('rejects `cond`, `guard` and `actions` on setup() transition objects at the type level', () => {
    const s = setup({
      actions: { track: () => {} },
      guards: { isReady: () => true }
    });

    if (false) {
      s.createMachine({
        initial: 'a',
        states: {
          a: {
            on: {
              // @ts-expect-error - transition objects have no `cond` key in v6
              go: { target: 'b', cond: () => false }
            }
          },
          b: {}
        }
      });
      s.createMachine({
        initial: 'a',
        states: {
          a: {
            // @ts-expect-error - eventless transitions neither
            always: { target: 'b', cond: () => false }
          },
          b: {}
        }
      });
      s.createMachine({
        initial: 'a',
        states: {
          a: {
            after: {
              // @ts-expect-error - delayed transitions neither
              1000: { target: 'b', cond: () => false }
            }
          },
          b: {}
        }
      });
      s.createMachine({
        initial: 'a',
        states: {
          a: {
            on: {
              // @ts-expect-error - transition objects have no `actions` key in v6
              go: { target: 'b', actions: 'track' }
            }
          },
          b: {}
        }
      });
      s.createMachine({
        initial: 'a',
        states: {
          a: {
            on: {
              // @ts-expect-error - transition objects have no `actions` key in v6
              go: { target: 'b', actions: { type: 'track' } }
            }
          },
          b: {}
        }
      });
      s.createMachine({
        initial: 'a',
        states: {
          a: {
            on: {
              // @ts-expect-error - transition objects have no `guard` key in v6
              go: { target: 'b', guard: 'isReady' }
            }
          },
          b: {}
        }
      });
    }

    expect(true).toBe(true);
  });

  describe('createMachine second argument', () => {
    it('throws when implementations are passed as a second argument', () => {
      expect(() =>
        (createMachine as any)(
          { initial: 'a', states: { a: {} } },
          {
            actions: { track: () => {} }
          }
        )
      ).toThrowError(
        'createMachine(config) takes one argument; the second argument (implementations) was removed.'
      );
    });

    it('throws through setup().createMachine', () => {
      expect(() =>
        (setup({}).createMachine as any)({}, { actions: {} })
      ).toThrowError('takes one argument');
    });

    it('accepts an explicit undefined second argument', () => {
      expect(() => (createMachine as any)({}, undefined)).not.toThrow();
    });
  });

  describe('removed `systemId` on child actors', () => {
    const logic = createMachine({});

    const startErrorMessage = (machine: any) => {
      const actor = createActor(machine);
      actor.subscribe({ error: () => {} });
      actor.start();
      return (actor.getSnapshot() as any).error?.message;
    };

    it('throws on invoke `systemId`', () => {
      expect(() =>
        createMachine({
          initial: 'a',
          states: {
            a: { invoke: [{ src: logic }, { src: logic, systemId: 'x' }] }
          }
        } as any)
      ).toThrowError('Use "registryKey"');
    });

    it('throws on invoke `systemId` through setup().createMachine', () => {
      expect(() =>
        setup({ actors: { logic } }).createMachine({
          invoke: { src: 'logic', systemId: 'x' }
        } as any)
      ).toThrowError('Use "registryKey"');
    });

    it('rejects nested invoke systemId in the StateMachine constructor', () => {
      expect(
        () =>
          new StateMachine({
            initial: 'active',
            states: { active: { invoke: { src: logic, systemId: 'worker' } } }
          } as any)
      ).toThrowError('Use "registryKey"');
    });

    it('rejects systemId before converting JSON invoke definitions', () => {
      expect(() =>
        machineFromJSON(
          {
            id: 'parent',
            invoke: [{ src: 'worker', systemId: 'worker' }]
          } as any,
          { actors: { worker: logic } }
        )
      ).toThrowError('Use "registryKey"');
    });

    it('discards earlier context spawns if a later spawn uses systemId', () => {
      const machine = createMachine({
        context: ({ spawn }) => {
          const first = spawn(logic, { registryKey: 'first' });
          const second = spawn(logic, { systemId: 'second' } as any);
          return { first, second };
        }
      });
      const actor = createActor(machine);
      expect(actor.getSnapshot()).toMatchObject({
        status: 'error',
        error: expect.objectContaining({
          message: expect.stringContaining('Use "registryKey"')
        })
      });
      expect(actor.system.get('first')).toBeUndefined();
    });

    it('throws on enq.spawn `systemId`', () => {
      const machine = createMachine({
        entry: (_, enq) => {
          enq.spawn(logic, { systemId: 'x' } as any);
        }
      });

      expect(startErrorMessage(machine)).toContain('Use "registryKey"');
    });

    it('throws on context spawn `systemId`', () => {
      const machine = createMachine({
        context: ({ spawn }) => ({
          ref: spawn(logic, { systemId: 'x' } as any)
        })
      });

      expect(startErrorMessage(machine)).toContain('Use "registryKey"');
    });

    it('accepts an undefined `systemId` and a `registryKey`', () => {
      const machine = createMachine({
        invoke: { src: logic, registryKey: 'invoked', systemId: undefined },
        entry: (_: any, enq: any) => {
          enq.spawn(logic, {
            registryKey: 'spawned',
            systemId: undefined
          } as any);
        }
      } as any);
      const actor = createActor(machine).start();

      expect(actor.getSnapshot().status).toBe('active');
      expect(actor.system.get('invoked')).toBeDefined();
      expect(actor.system.get('spawned')).toBeDefined();
    });
  });

  describe('createActor options', () => {
    const machine = createMachine({});

    it.each([
      ['systemId', 'Use "registryKey"'],
      ['state', 'restoreActor(logic, snapshot) from "xstate/persist"'],
      ['snapshot', 'restoreActor(logic, snapshot) from "xstate/persist"'],
      ['devTools', 'Pass the "inspect" option instead'],
      ['parent', 'Create child actors through invoke, spawn, or enq.spawn'],
      ['deferEvents', '"deferEvents" actor option was removed'],
      ['execute', '"execute" actor option was removed']
    ])('throws on removed option `%s`', (key, message) => {
      expect(() => createActor(machine, { [key]: 'x' } as any)).toThrowError(
        message
      );
    });

    it('throws on an unknown option and lists the supported ones', () => {
      expect(() =>
        createActor(machine, { inptu: { id: 1 } } as any)
      ).toThrowError(
        'Unknown actor option "inptu". Supported options: clock, logger, syncSnapshot, id, registryKey, input, simulate, src, inspect, onRejectedEvent, onRejection, onUnhandledEvent.'
      );
    });

    it('accepts every supported option', () => {
      expect(() =>
        createActor(machine, {
          id: 'a',
          registryKey: 'a',
          input: undefined,
          inspect: () => {},
          logger: () => {},
          onRejectedEvent: () => {},
          onUnhandledEvent: () => {}
        } as any)
      ).not.toThrow();
    });
  });
});
