import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  createActor,
  createMachine,
  _hotSwapActorLogic,
  machineFromJSON,
  machineToJSON,
  setup,
  SimulatedClock,
  types,
  initialTransition,
  transition,
  type EventFrom,
  type RejectionEmittedEvent,
  type RejectionFrom,
  type ReservedMachineEvent
} from '../src/index.ts';
import { z } from 'zod';
import { restoreActor } from '../src/persist/index.ts';
import { standardSchemaValidator } from '../src/validation/index.ts';

describe('transition rejection', () => {
  it('checks typed rejection reasons and consumes the event before parent fallback', () => {
    const parent = vi.fn();
    const machine = createMachine({
      schemas: {
        events: { submit: types<void>() },
        rejections: {
          'email.required': types<void>(),
          'balance.insufficient': types<{
            available: number;
            required: number;
          }>()
        }
      },
      id: 'checkout',
      initial: 'editing',
      on: { submit: (_, enq) => enq(parent) },
      states: {
        editing: {
          on: {
            submit: ({ reject }) =>
              reject([
                { type: 'email.required' },
                { type: 'balance.insufficient', available: 20, required: 50 }
              ])
          }
        }
      }
    });
    const actor = createActor(machine).start();
    const snapshot = actor.getSnapshot();
    expect(snapshot.check({ type: 'submit' })).toEqual({
      status: 'rejected',
      rejections: [
        {
          source: 'checkout.editing',
          reasons: [
            { type: 'email.required' },
            { type: 'balance.insufficient', available: 20, required: 50 }
          ]
        }
      ]
    });
    expect(snapshot.can({ type: 'submit' })).toBe(false);
    actor.send({ type: 'submit' });
    expect(actor.getSnapshot().value).toBe('editing');
    expect(parent).not.toHaveBeenCalled();
    const result = snapshot.check({ type: 'submit' });
    if (result.status === 'rejected' || result.status === 'partial') {
      for (const reason of result.rejections[0].reasons) {
        if (reason.type === 'balance.insufficient') {
          expectTypeOf(reason.available).toEqualTypeOf<number>();
        }
      }
    }
    expectTypeOf<RejectionFrom<typeof machine>>().toMatchTypeOf<
      | { type: 'email.required' }
      | { type: 'balance.insufficient'; available: number; required: number }
    >();
    actor.stop();
  });

  it('continues parent fallback when a handler returns undefined', () => {
    const machine = createMachine({
      initial: 'editing',
      on: { submit: { target: '.submitted' } },
      states: { editing: { on: { submit: () => undefined } }, submitted: {} }
    });
    const actor = createActor(machine).start();
    expect(actor.getSnapshot().check({ type: 'submit' }).status).toBe(
      'accepted'
    );
    actor.send({ type: 'submit' });
    expect(actor.getSnapshot().value).toBe('submitted');
    actor.stop();
  });

  it('accepts a selected targetless handler with no effects', () => {
    const machine = createMachine({ on: { go: () => ({}) } });
    const actor = createActor(machine).start();
    expect(actor.getSnapshot().check({ type: 'go' })).toEqual({
      status: 'accepted'
    });
    expect(actor.getSnapshot().can({ type: 'go' })).toBe(true);
    actor.stop();
  });

  it('reports partial acceptance and executes only accepting regions', () => {
    const effect = vi.fn();
    const machine = createMachine({
      id: 'parallel',
      schemas: { rejections: { blocked: types<void>() } },
      type: 'parallel',
      states: {
        payment: {
          on: { submit: ({ reject }) => reject([{ type: 'blocked' }]) }
        },
        activity: {
          initial: 'idle',
          states: {
            idle: {
              on: {
                submit: (_, enq) => {
                  enq(effect);
                  return { target: 'recorded' };
                }
              }
            },
            recorded: {}
          }
        },
        unrelated: {}
      }
    });
    const actor = createActor(machine).start();
    const snapshot = actor.getSnapshot();
    expect(snapshot.check({ type: 'submit' })).toEqual({
      status: 'partial',
      rejections: [
        { source: 'parallel.payment', reasons: [{ type: 'blocked' }] }
      ]
    });
    expect(snapshot.can({ type: 'submit' })).toBe(true);
    expect(effect).not.toHaveBeenCalled();
    actor.send({ type: 'submit' });
    expect(effect).toHaveBeenCalledTimes(1);
    expect(actor.getSnapshot().matches({ activity: 'recorded' })).toBe(true);
    actor.stop();
  });

  it('rejects invalid names, payloads, and empty arrays at compile time', () => {
    const machine = setup({
      schemas: { rejections: { blocked: types<{ count: number }>() } }
    }).createMachine({
      on: {
        go: ({ reject }) => {
          if (false) {
            // @ts-expect-error Unknown rejection type
            reject([{ type: 'unknown' }]);
            // @ts-expect-error Missing rejection payload
            reject([{ type: 'blocked' }]);
            // @ts-expect-error Rejection needs at least one reason
            reject([]);
          }
          return reject([{ type: 'blocked', count: 1 }]);
        }
      }
    });
    const actor = createActor(machine).start();
    const result = actor.getSnapshot().check({ type: 'go' });
    if (result.status === 'rejected' || result.status === 'partial') {
      expectTypeOf(result.rejections[0].reasons[0]).toMatchTypeOf<{
        type: 'blocked';
        count: number;
      }>();
    }
    actor.stop();
  });

  it('supports guarded JSON rejection branches, expressions, and round trips', () => {
    const definition = {
      '@exprLang': 'test',
      id: 'json',
      initial: 'editing',
      context: { available: 20, required: 50 },
      states: {
        editing: {
          on: {
            submit: [
              {
                guard: { type: 'insufficientBalance' },
                reject: [
                  {
                    type: 'balance.insufficient',
                    available: { '@expr': 'context.available' },
                    required: { '@expr': 'context.required' }
                  }
                ]
              },
              { target: 'submitted' }
            ]
          }
        },
        submitted: {}
      }
    } satisfies import('../src/index.ts').MachineJSON;
    const machine = machineFromJSON(definition, {
      guards: { insufficientBalance: () => true },
      evaluators: {
        test: ({ source, scope }) =>
          Reflect.get(Object(scope.context), source.split('.')[1])
      }
    });
    const actor = createActor(machine).start();
    expect(actor.getSnapshot().check({ type: 'submit' })).toEqual({
      status: 'rejected',
      rejections: [
        {
          source: 'json.editing',
          reasons: [
            { type: 'balance.insufficient', available: 20, required: 50 }
          ]
        }
      ]
    });
    actor.send({ type: 'submit' });
    expect(actor.getSnapshot().value).toBe('editing');
    expect(machineToJSON(machine)).toEqual(definition);
    actor.stop();
  });
  it('rejects enqueueing before rejection without running the queued effect', () => {
    const effect = vi.fn();
    const machine = createMachine({
      schemas: { rejections: { blocked: types<void>() } },
      on: {
        go: ({ reject }, enq) => {
          enq(effect);
          return reject([{ type: 'blocked' }]);
        }
      }
    });
    const actor = createActor(machine).start();
    expect(() => actor.getSnapshot().check({ type: 'go' })).toThrow(
      'cannot enqueue effects'
    );
    expect(effect).not.toHaveBeenCalled();
    actor.stop();
  });

  it('rejects spawning before rejection during a check', () => {
    const machine = setup({
      schemas: { rejections: { blocked: types<void>() } },
      actors: {
        worker: createMachine({})
      }
    }).createMachine({
      on: {
        go: ({ actors, reject }, enq) => {
          enq.spawn(actors.worker);
          return reject([{ type: 'blocked' }]);
        }
      }
    });
    const actor = createActor(machine).start();
    expect(() => actor.getSnapshot().check({ type: 'go' })).toThrow(
      'cannot enqueue effects'
    );
    actor.stop();
  });

  it('validates malformed rejection-shaped results before execution', () => {
    const machine = createMachine({
      schemas: { rejections: { blocked: types<void>() } },
      context: { count: 0 },
      on: {
        go: (() => ({ reject: [], context: { count: 1 } })) as any
      }
    });
    const actor = createActor(machine).start();
    expect(() => actor.getSnapshot().check({ type: 'go' })).toThrow('nonempty');
    expect(actor.getSnapshot().context.count).toBe(0);
    actor.stop();
  });

  it('keeps explicit rejection separate from unhandled and terminal events', () => {
    const onUnhandledEvent = vi.fn();
    const machine = createMachine({
      schemas: { rejections: { blocked: types<void>() } },
      initial: 'active',
      states: {
        active: {
          on: {
            go: ({ reject }) => reject([{ type: 'blocked' }]),
            finish: { target: 'done' }
          }
        },
        done: { type: 'final' }
      }
    });
    const actor = createActor(machine, { onUnhandledEvent }).start();
    const snapshot = actor.getSnapshot();
    expect(snapshot.check({ type: 'unknown' })).toEqual({
      status: 'unhandled'
    });
    actor.send({ type: 'go' });
    expect(onUnhandledEvent).not.toHaveBeenCalled();
    expect(snapshot.toJSON()).not.toHaveProperty('check');
    expect(actor.getPersistedSnapshot()).not.toHaveProperty('check');
    actor.send({ type: 'finish' });
    expect(actor.getSnapshot().check({ type: 'go' })).toEqual({
      status: 'unhandled'
    });
  });

  it('continues JSON alternatives after a failed guard and blocks them after rejection', () => {
    const makeMachine = (blocked: boolean) =>
      machineFromJSON(
        {
          initial: 'idle',
          states: {
            idle: {
              on: {
                go: [
                  { guard: { type: 'blocked' }, reject: [{ type: 'blocked' }] },
                  { target: 'done' }
                ]
              }
            },
            done: {}
          }
        },
        { guards: { blocked: () => blocked } }
      );
    for (const blocked of [false, true]) {
      const actor = createActor(makeMachine(blocked)).start();
      expect(actor.getSnapshot().check({ type: 'go' }).status).toBe(
        blocked ? 'rejected' : 'accepted'
      );
      actor.send({ type: 'go' });
      expect(actor.getSnapshot().value).toBe(blocked ? 'idle' : 'done');
      actor.stop();
    }
    expect(() =>
      machineFromJSON({
        on: {
          go: {
            // @ts-expect-error Invalid runtime JSON has an empty reasons array
            reject: []
          }
        }
      })
    ).toThrow('nonempty');
    expect(() =>
      machineFromJSON(
        JSON.parse(
          '{"on":{"go":{"reject":[{"type":"blocked"}],"target":"done"}}}'
        )
      )
    ).toThrow('cannot have');
  });

  it('does not loop on a rejecting eventless handler', () => {
    const machine = createMachine({
      schemas: { rejections: { blocked: types<void>() } },
      initial: 'idle',
      states: {
        idle: { always: ({ reject }) => reject([{ type: 'blocked' }]) }
      }
    });
    const actor = createActor(machine).start();
    expect(actor.getSnapshot().value).toBe('idle');
    expect(actor.getSnapshot().status).toBe('active');
    actor.stop();
  });

  it('validates rejection payloads against runtime schemas', () => {
    const machine = machineFromJSON(
      { on: { go: { reject: [{ type: 'blocked', count: 'wrong' }] } } },
      {
        schemas: {
          rejections: {
            blocked: {
              '~standard': {
                version: 1,
                vendor: 'test',
                validate: (value) =>
                  typeof value === 'object' &&
                  value &&
                  'count' in value &&
                  typeof value.count === 'number'
                    ? { value }
                    : { issues: [{ message: 'count must be a number' }] }
              }
            }
          }
        }
      }
    );
    const actor = createActor(machine).start();
    expect(() => actor.getSnapshot().check({ type: 'go' })).toThrow(
      'count must be a number'
    );
    actor.stop();
  });

  it('keeps wildcard rejection names literal', () => {
    const machine = setup({
      schemas: {
        rejections: { 'policy.*': types<{ count: number }>() }
      }
    }).createMachine({
      on: {
        go: ({ reject }) => {
          if (false) {
            // @ts-expect-error Rejection schema keys are exact names
            return reject([{ type: 'policy.limit', count: 1 }]);
          }
          return reject([{ type: 'policy.*', count: 1 }]);
        }
      }
    });
    const actor = createActor(machine).start();
    expect(actor.getSnapshot().check({ type: 'go' }).status).toBe('rejected');
    actor.stop();
  });

  it('types rejection payloads from transforming schema inputs', () => {
    const machine = setup({
      validator: standardSchemaValidator(),
      schemas: {
        rejections: {
          blocked: z.object({ count: z.string().transform(Number) })
        }
      }
    }).createMachine({
      on: {
        go: ({ reject }) => {
          if (false) {
            // @ts-expect-error Runtime validation receives the schema input
            return reject([{ type: 'blocked', count: 1 }]);
          }
          return reject([{ type: 'blocked', count: '1' }]);
        }
      }
    });
    const actor = createActor(machine).start();
    expect(actor.getSnapshot().check({ type: 'go' }).status).toBe('rejected');
    actor.stop();
  });

  it('infers rejection schemas declared on setup-created machines', () => {
    const machine = setup({}).createMachine({
      schemas: { rejections: { blocked: types<{ count: number }>() } },
      on: {
        go: ({ reject }) => reject([{ type: 'blocked', count: 1 }])
      }
    });
    expectTypeOf<RejectionFrom<typeof machine>>().toMatchTypeOf<{
      type: 'blocked';
      count: number;
    }>();
    expectTypeOf<{ type: 'blocked'; count: number }>().toMatchTypeOf<
      RejectionFrom<typeof machine>
    >();
    const actor = createActor(machine).start();
    expect(actor.getSnapshot().check({ type: 'go' }).status).toBe('rejected');
    actor.stop();
  });
  it('revives code-authored rejection handlers with their bound reject helper', () => {
    const original = createMachine({
      schemas: { rejections: { blocked: types<void>() } },
      on: { go: ({ reject }) => reject([{ type: 'blocked' }]) }
    });
    const json = JSON.parse(JSON.stringify(machineToJSON(original)));
    const revived = machineFromJSON(json, {
      evaluators: {
        ts: ({ source, scope }) =>
          Function(`return (${source});`)()(scope, scope.enq)
      }
    });
    const actor = createActor(revived).start();
    expect(actor.getSnapshot().check({ type: 'go' }).status).toBe('rejected');
    actor.send({ type: 'go' });
    expect(actor.getSnapshot().status).toBe('active');
    actor.stop();
  });
  it('preserves optional runtime rejection input fields', () => {
    const schemas = {
      blocked: z.object({
        required: z.number(),
        count: z.number().optional(),
        label: z.string().default('default')
      })
    };
    const machine = createMachine({
      schemas: { rejections: schemas },
      on: {
        go: ({ reject }) => {
          if (false) {
            // @ts-expect-error The schema still requires required
            reject([{ type: 'blocked' }]);
            reject([
              { type: 'blocked', required: 1, count: 2, label: 'custom' }
            ]);
          }
          return reject([{ type: 'blocked', required: 1 }]);
        }
      }
    });
    const setupMachine = setup({
      schemas: { rejections: schemas }
    }).createMachine({
      on: { go: ({ reject }) => reject([{ type: 'blocked', required: 1 }]) }
    });
    expectTypeOf<RejectionFrom<typeof machine>>().toMatchTypeOf<{
      type: 'blocked';
      required: number;
      count?: number;
      label?: string;
    }>();
    for (const logic of [machine, setupMachine]) {
      const actor = createActor(logic).start();
      const result = actor.getSnapshot().check({ type: 'go' });
      expect(result.status).toBe('rejected');
      if (result.status === 'rejected')
        expect(result.rejections[0].reasons).toEqual([
          { type: 'blocked', required: 1 }
        ]);
      actor.stop();
    }
  });

  it('uses extension rejection schemas for matching names and keeps the other base names', () => {
    const machine = setup({
      schemas: {
        rejections: {
          blocked: z.object({ old: z.number() }),
          quota: z.object({ limit: z.number() })
        }
      }
    })
      .extend({
        schemas: {
          rejections: { blocked: z.object({ replacement: z.string() }) }
        }
      })
      .createMachine({
        id: 'checkout',
        on: {
          go: ({ reject }) => {
            if (false) {
              // @ts-expect-error The extension replaces the base blocked schema
              reject([{ type: 'blocked', old: 1 }]);
            }
            return reject([
              { type: 'blocked', replacement: 'wait' },
              { type: 'quota', limit: 2 }
            ]);
          }
        }
      });

    const actor = createActor(machine).start();
    expect(actor.getSnapshot().check({ type: 'go' })).toEqual({
      status: 'rejected',
      rejections: [
        {
          source: 'checkout',
          reasons: [
            { type: 'blocked', replacement: 'wait' },
            { type: 'quota', limit: 2 }
          ]
        }
      ]
    });
    actor.stop();
  });

  it('preserves optional rejection maps in setup extensions', () => {
    const base = types<{ old: number }>();
    const replacement = types<{ replacement: string }>();
    const quota = types<{ limit: number }>();
    const loadSchemas = (): {
      rejections?: { blocked: typeof replacement; quota: typeof quota };
    } => ({});

    const optionalOnly = setup({}).extend({ schemas: loadSchemas() });
    expectTypeOf(optionalOnly.schemas.rejections).toEqualTypeOf<
      { blocked: typeof replacement; quota: typeof quota } | undefined
    >();
    expect(optionalOnly.schemas.rejections).toBeUndefined();

    const optionalMachine = optionalOnly.createMachine({
      initial: 'idle',
      states: {
        idle: {
          on: {
            go: ({ reject }) =>
              reject([
                { type: 'blocked', replacement: 'wait' },
                { type: 'quota', limit: 2 }
              ])
          }
        }
      }
    });
    expectTypeOf<RejectionFrom<typeof optionalMachine>>().toMatchTypeOf<
      | { type: 'blocked'; replacement: string }
      | { type: 'quota'; limit: number }
    >();

    const withBase = setup({
      schemas: { rejections: { blocked: base } }
    }).extend({ schemas: loadSchemas() });
    expectTypeOf(withBase.schemas.rejections.blocked).toEqualTypeOf<
      typeof base | typeof replacement
    >();
    expect(withBase.schemas.rejections.blocked).toBe(base);

    const mergedMachine = withBase.createMachine({
      initial: 'idle',
      states: {
        idle: {
          on: {
            go: ({ reject }) =>
              reject([
                { type: 'blocked', old: 1 },
                { type: 'blocked', replacement: 'wait' },
                { type: 'quota', limit: 2 }
              ])
          }
        }
      }
    });
    expectTypeOf<RejectionFrom<typeof mergedMachine>>().toMatchTypeOf<
      | { type: 'blocked'; old: number }
      | { type: 'blocked'; replacement: string }
      | { type: 'quota'; limit: number }
    >();
  });

  it('merges setup and inline rejection maps with setup taking precedence', () => {
    const machine = setup({
      schemas: { rejections: { blocked: types<{ setup: number }>() } }
    }).createMachine({
      schemas: {
        rejections: {
          quota: types<{ limit: number }>(),
          blocked: types<{ inline: string }>()
        }
      },
      initial: 'idle',
      states: {
        idle: {
          on: {
            go: ({ reject }) => {
              if (false) {
                // @ts-expect-error Setup overrides the inline blocked payload
                reject([{ type: 'blocked', inline: 'wrong' }]);
              }
              return reject([
                { type: 'blocked', setup: 1 },
                { type: 'quota', limit: 2 }
              ]);
            }
          }
        }
      }
    });
    type Expected =
      | { type: 'blocked'; setup: number }
      | { type: 'quota'; limit: number };
    expectTypeOf<RejectionFrom<typeof machine>>().toMatchTypeOf<Expected>();
    expectTypeOf<Expected>().toMatchTypeOf<RejectionFrom<typeof machine>>();
    const actor = createActor(machine).start();
    const result = actor.getSnapshot().check({ type: 'go' });
    expect(result.status).toBe('rejected');
    if (result.status === 'rejected')
      expect(result.rejections[0].reasons).toEqual([
        { type: 'blocked', setup: 1 },
        { type: 'quota', limit: 2 }
      ]);
    actor.stop();
  });
});

describe('onRejection', () => {
  const checkout = createMachine({
    id: 'checkout',
    schemas: {
      events: { submit: types<void>(), edit: types<void>() },
      rejections: {
        'email.required': types<void>(),
        'balance.insufficient': types<{
          available: number;
          required: number;
        }>()
      }
    },
    initial: 'editing',
    states: {
      editing: {
        on: {
          submit: ({ reject }) =>
            reject([
              { type: 'balance.insufficient', available: 20, required: 50 }
            ]),
          edit: {}
        }
      }
    }
  });

  it('reports typed rejections for a sent event', () => {
    const onRejection = vi.fn();
    const actor = createActor(checkout, {
      onRejection: (event, rejections, snapshot) => {
        expectTypeOf(event.type).toEqualTypeOf<
          'submit' | 'edit' | ReservedMachineEvent['type']
        >();
        const reason = rejections[0].reasons[0];
        if (reason.type === 'balance.insufficient') {
          expectTypeOf(reason.available).toEqualTypeOf<number>();
        }
        onRejection(event, rejections, snapshot.value);
      }
    }).start();

    actor.send({ type: 'submit' });

    expect(onRejection).toHaveBeenCalledTimes(1);
    expect(onRejection).toHaveBeenCalledWith(
      { type: 'submit' },
      [
        {
          source: 'checkout.editing',
          reasons: [
            { type: 'balance.insufficient', available: 20, required: 50 }
          ]
        }
      ],
      'editing'
    );
    const check = actor.getSnapshot().check({ type: 'submit' });
    expect(check.status).toBe('rejected');
    expect(onRejection.mock.calls[0][1]).toEqual(
      check.status === 'rejected' ? check.rejections : undefined
    );
    actor.stop();
  });

  it('is not called for accepted or unhandled events', () => {
    const onRejection = vi.fn();
    const actor = createActor(checkout, {
      onRejection,
      onUnhandledEvent: () => {}
    }).start();

    actor.send({ type: 'edit' });
    actor.send({ type: 'unknown' } as any);

    expect(onRejection).not.toHaveBeenCalled();
    actor.stop();
  });

  it('reports the rejecting region of a partially accepted event', () => {
    const onRejection = vi.fn();
    const machine = createMachine({
      id: 'parallel',
      schemas: { rejections: { blocked: types<void>() } },
      type: 'parallel',
      states: {
        payment: {
          on: { submit: ({ reject }) => reject([{ type: 'blocked' }]) }
        },
        activity: {
          initial: 'idle',
          states: {
            idle: { on: { submit: { target: 'recorded' } } },
            recorded: {}
          }
        }
      }
    });
    const actor = createActor(machine, { onRejection }).start();

    actor.send({ type: 'submit' });

    expect(actor.getSnapshot().matches({ activity: 'recorded' })).toBe(true);
    expect(onRejection).toHaveBeenCalledTimes(1);
    expect(onRejection.mock.calls[0][1]).toEqual([
      { source: 'parallel.payment', reasons: [{ type: 'blocked' }] }
    ]);
    actor.stop();
  });

  it('adds rejections to the transition inspection event', () => {
    const transitions: any[] = [];
    const actor = createActor(checkout, {
      inspect: (ev) => {
        if (ev.type === '@xstate.transition') transitions.push(ev);
      }
    }).start();

    actor.send({ type: 'submit' });
    actor.send({ type: 'edit' });

    const submit = transitions.find((t) => t.event.type === 'submit');
    const edit = transitions.find((t) => t.event.type === 'edit');
    expect(submit.rejections).toEqual([
      {
        source: 'checkout.editing',
        reasons: [{ type: 'balance.insufficient', available: 20, required: 50 }]
      }
    ]);
    expect(edit.rejections).toEqual([]);
    expect(transitions[0].rejections).toEqual([]);
    actor.stop();
  });

  it('does not report rejections from snapshot.check', () => {
    const onRejection = vi.fn();
    const actor = createActor(checkout, { onRejection }).start();
    actor.getSnapshot().check({ type: 'submit' });
    actor.getSnapshot().can({ type: 'submit' });
    expect(onRejection).not.toHaveBeenCalled();
    actor.stop();
  });

  it('reports rejections from a delayed transition with the delayed event', () => {
    const clock = new SimulatedClock();
    const onRejection = vi.fn();
    const transitions: any[] = [];
    const machine = createMachine({
      id: 'delayed',
      schemas: { rejections: { blocked: types<void>() } },
      initial: 'waiting',
      states: {
        waiting: {
          after: { 10: ({ reject }) => reject([{ type: 'blocked' }]) }
        }
      }
    });
    const actor = createActor(machine, {
      clock,
      onRejection,
      inspect: (ev) => {
        if (ev.type === '@xstate.transition') transitions.push(ev);
      }
    }).start();

    clock.increment(10);

    expect(onRejection).toHaveBeenCalledTimes(1);
    expect(onRejection.mock.calls[0][0]).toMatchObject({
      type: 'xstate.after',
      delay: 10
    });
    expect(onRejection.mock.calls[0][1]).toEqual([
      { source: 'delayed.waiting', reasons: [{ type: 'blocked' }] }
    ]);
    expect(transitions.at(-1).rejections).toEqual([
      { source: 'delayed.waiting', reasons: [{ type: 'blocked' }] }
    ]);
    actor.stop();
  });

  it('does not report rejections from ordinary raised events', () => {
    const onRejection = vi.fn();
    const machine = createMachine({
      schemas: {
        events: { go: types<void>() },
        internalEvents: { inner: types<void>() },
        rejections: { blocked: types<void>() }
      },
      initial: 'idle',
      states: {
        idle: {
          on: {
            go: (_, enq) => {
              enq.raise({ type: 'inner' });
            },
            inner: ({ reject }) => reject([{ type: 'blocked' }])
          }
        }
      }
    });
    const actor = createActor(machine, { onRejection }).start();
    actor.send({ type: 'go' });
    expect(onRejection).not.toHaveBeenCalled();
    actor.stop();
  });

  it('reports a rejected child completion as a lifecycle event', () => {
    const onRejection = vi.fn();
    const child = createMachine({
      initial: 'done',
      states: { done: { type: 'final' } }
    });
    const machine = createMachine({
      id: 'parent',
      schemas: {
        events: { go: types<{ email: string }>() },
        rejections: { blocked: types<void>() }
      },
      initial: 'running',
      states: {
        running: {
          invoke: {
            src: child,
            onDone: ({ reject }) => reject([{ type: 'blocked' }])
          }
        }
      }
    });
    const actor = createActor(machine, {
      onRejection: (event, rejections) => {
        const type: (typeof event)['type'] = 'xstate.done.actor';
        void type;
        if (event.type === 'go') {
          expectTypeOf(event.email).toEqualTypeOf<string>();
        }
        onRejection(event.type, rejections);
      }
    }).start();

    expect(onRejection).toHaveBeenCalledExactlyOnceWith('xstate.done.actor', [
      { source: 'parent.running', reasons: [{ type: 'blocked' }] }
    ]);
    actor.stop();
  });

  it('keeps rejections with their event through execution-error recovery', () => {
    const onRejection = vi.fn();
    const transitions: any[] = [];
    const machine = createMachine({
      id: 'recover',
      schemas: {
        events: { submit: types<void>() },
        rejections: { blocked: types<void>() }
      },
      type: 'parallel',
      onError: { target: '.status.failed' },
      states: {
        payment: {
          on: { submit: ({ reject }) => reject([{ type: 'blocked' }]) }
        },
        status: {
          initial: 'idle',
          states: {
            idle: {
              on: {
                submit: (_, enq) => {
                  enq(() => {
                    throw new Error('effect failed');
                  });
                  return { target: 'sent' };
                }
              }
            },
            sent: {},
            failed: {}
          }
        }
      }
    });
    const actor = createActor(machine, {
      onRejection,
      inspect: (ev) => {
        if (ev.type === '@xstate.transition') transitions.push(ev);
      }
    }).start();

    actor.send({ type: 'submit' });

    expect(actor.getSnapshot().matches({ status: 'failed' })).toBe(true);
    expect(onRejection).toHaveBeenCalledExactlyOnceWith(
      { type: 'submit' },
      [{ source: 'recover.payment', reasons: [{ type: 'blocked' }] }],
      expect.anything()
    );
    const recovery = transitions.find(
      (t) => t.event.type === 'xstate.error.execution'
    );
    expect(recovery.rejections).toEqual([]);
    actor.stop();
  });

  it('keeps rejections on the original event when recovery is unavailable', () => {
    const transitions: any[] = [];
    const machine = createMachine({
      id: 'norecover',
      schemas: {
        events: { submit: types<void>() },
        rejections: { blocked: types<void>() }
      },
      type: 'parallel',
      states: {
        payment: {
          on: { submit: ({ reject }) => reject([{ type: 'blocked' }]) }
        },
        status: {
          on: {
            submit: (_, enq) => {
              enq(() => {
                throw new Error('effect failed');
              });
            }
          }
        }
      }
    });
    const actor = createActor(machine, {
      inspect: (ev) => {
        if (ev.type === '@xstate.transition') transitions.push(ev);
      }
    });
    actor.subscribe({ error: () => {} });
    actor.start();

    actor.send({ type: 'submit' });

    expect(actor.getSnapshot().status).toBe('error');
    const submit = transitions.findLast((t) => t.event.type === 'submit');
    expect(submit.rejections).toEqual([
      { source: 'norecover.payment', reasons: [{ type: 'blocked' }] }
    ]);
  });

  it('reports rejections from the recovery transition itself', () => {
    const onRejection = vi.fn();
    const machine = createMachine({
      id: 'recovery',
      schemas: {
        events: { go: types<void>() },
        rejections: { 'cannot.recover': types<void>() }
      },
      onError: ({ reject }) => reject([{ type: 'cannot.recover' }]),
      on: {
        go: (_, enq) => {
          enq(() => {
            throw new Error('effect failed');
          });
        }
      }
    });
    const actor = createActor(machine, { onRejection }).start();

    actor.send({ type: 'go' });

    expect(onRejection).toHaveBeenCalledTimes(1);
    expect(onRejection.mock.calls[0][0].type).toBe('xstate.error.execution');
    expect(onRejection.mock.calls[0][1]).toEqual([
      { source: 'recovery', reasons: [{ type: 'cannot.recover' }] }
    ]);
    actor.stop();
  });
});

describe('rejections across actors', () => {
  const form = createMachine({
    id: 'form',
    schemas: {
      events: { submit: types<{ email: string }>() },
      rejections: {
        'email.required': types<void>(),
        'email.taken': types<{ email: string }>()
      }
    },
    on: {
      submit: ({ event, reject }) =>
        event.email
          ? reject([{ type: 'email.taken', email: event.email }])
          : reject([{ type: 'email.required' }])
    }
  });

  it('delivers a child rejection to the invoke onRejection', () => {
    const received = vi.fn();
    const parent = createMachine({
      id: 'parent',
      actors: { form },
      invoke: {
        src: 'form',
        id: 'form',
        onRejection: ({ event }, enq) => {
          expectTypeOf(event.type).toEqualTypeOf<'xstate.rejection.actor'>();
          const reason = event.rejections[0].reasons[0];
          if (reason.type === 'email.taken') {
            expectTypeOf(reason.email).toEqualTypeOf<string>();
          }
          enq(received, event.actorId, event.event, event.rejections);
        }
      }
    });
    const actor = createActor(parent).start();

    actor.getSnapshot().children.form!.send({ type: 'submit', email: 'a@b.c' });

    expect(received).toHaveBeenCalledExactlyOnceWith(
      'form',
      { type: 'submit', email: 'a@b.c' },
      [
        {
          source: 'form',
          reasons: [{ type: 'email.taken', email: 'a@b.c' }]
        }
      ]
    );
    actor.stop();
  });

  it('does not relay rejections without an invoke onRejection', () => {
    const transitions: any[] = [];
    const parent = createMachine({
      actors: { form },
      invoke: { src: 'form', id: 'form' }
    });
    const actor = createActor(parent, {
      inspect: (ev) => {
        if (ev.type === '@xstate.transition') transitions.push(ev);
      }
    }).start();

    actor.getSnapshot().children.form!.send({ type: 'submit', email: '' });

    expect(
      transitions.some((t) => t.event.type === 'xstate.rejection.actor')
    ).toBe(false);
    // The child's own inspection still carries the reasons.
    expect(transitions.at(-1).rejections).toEqual([
      { source: 'form', reasons: [{ type: 'email.required' }] }
    ]);
    actor.stop();
  });

  it('emits xstate.rejection to actor.on listeners', () => {
    const actor = createActor(form).start();
    const rejected = vi.fn();
    const wildcard = vi.fn();
    actor.on('xstate.rejection', (emitted) => {
      expectTypeOf(emitted.rejections[0].reasons[0]).toEqualTypeOf<
        RejectionFrom<typeof form>
      >();
      expectTypeOf(emitted.event.type).toEqualTypeOf<
        'submit' | ReservedMachineEvent['type']
      >();
      rejected(emitted);
    });
    actor.on('*', wildcard);

    actor.send({ type: 'submit', email: 'a@b.c' });

    expect(rejected).toHaveBeenCalledExactlyOnceWith({
      type: 'xstate.rejection',
      event: { type: 'submit', email: 'a@b.c' },
      rejections: [
        {
          source: 'form',
          reasons: [{ type: 'email.taken', email: 'a@b.c' }]
        }
      ]
    });
    // Wildcard listeners only see the machine's own emitted events.
    expect(wildcard).not.toHaveBeenCalled();
    actor.stop();
  });

  it('returns the rejection as an emit effect from transition()', () => {
    const [, effects] = transition(form, initialTransition(form)[0], {
      type: 'submit',
      email: ''
    });

    expect(effects).toContainEqual(
      expect.objectContaining({
        kind: 'emit',
        type: 'xstate.rejection',
        event: {
          type: 'xstate.rejection',
          event: { type: 'submit', email: '' },
          rejections: [
            { source: 'form', reasons: [{ type: 'email.required' }] }
          ]
        }
      })
    );
  });

  it('maps a spawned child rejection with listen', () => {
    const received = vi.fn();
    const parent = createMachine({
      schemas: {
        events: {
          formRejected: types<{ types: string[]; eventType: string }>()
        }
      },
      entry: (_, enq) => {
        const child = enq.spawn(form, { id: 'form' });
        enq.listen(
          child,
          'xstate.rejection',
          (
            emitted: RejectionEmittedEvent<
              RejectionFrom<typeof form>,
              EventFrom<typeof form>
            >
          ) => ({
            type: 'formRejected',
            types: emitted.rejections.flatMap((group) =>
              group.reasons.map((reason) => reason.type)
            ),
            eventType: emitted.event.type
          })
        );
      },
      on: {
        formRejected: ({ event }, enq) => {
          enq(received, event.types, event.eventType);
        }
      }
    });
    const actor = createActor(parent).start();

    actor.getSnapshot().children.form!.send({ type: 'submit', email: '' });

    expect(received).toHaveBeenCalledExactlyOnceWith(
      ['email.required'],
      'submit'
    );
    actor.stop();
  });

  it('types the rejected event to include built-in events', () => {
    createMachine({
      actors: { form },
      invoke: {
        src: 'form',
        onRejection: ({ event }) => {
          expectTypeOf(event.event.type).toEqualTypeOf<
            'submit' | ReservedMachineEvent['type']
          >();
          if (event.event.type === 'submit') {
            expectTypeOf(event.event.email).toEqualTypeOf<string>();
          }
        }
      }
    });
  });

  it('relays rejections from an invoked child restored from a snapshot', () => {
    const received = vi.fn();
    const parent = createMachine({
      id: 'parent',
      actors: { form },
      invoke: {
        src: 'form',
        id: 'form',
        onRejection: ({ event }, enq) => {
          enq(received, event.rejections[0].reasons[0].type);
        }
      }
    });
    const first = createActor(parent).start();
    const persisted = first.getPersistedSnapshot();
    first.stop();

    const restored = restoreActor(parent, persisted).start();
    restored.getSnapshot().children.form!.send({ type: 'submit', email: '' });

    expect(received).toHaveBeenCalledExactlyOnceWith('email.required');
    restored.stop();
  });

  it('does not relay from a restored spawned child that reused the invoke id', () => {
    const received = vi.fn();
    const parent = createMachine({
      actors: { form },
      invoke: {
        src: 'form',
        id: 'form',
        onRejection: (_, enq) => enq(received)
      },
      on: {
        replace: ({ children }, enq) => {
          enq.stop(children.form);
          enq.spawn('form', { id: 'form' });
        }
      }
    });
    const first = createActor(parent).start();
    first.send({ type: 'replace' });
    const persisted = first.getPersistedSnapshot();
    first.stop();

    const restored = restoreActor(parent, persisted).start();
    restored.getSnapshot().children.form!.send({ type: 'submit', email: '' });

    expect(received).not.toHaveBeenCalled();
    restored.stop();
  });

  it('follows onRejection added or removed by a hot swap', () => {
    const received = vi.fn();
    const withRelay = createMachine({
      id: 'parent',
      actors: { form },
      invoke: {
        src: 'form',
        id: 'form',
        onRejection: (_, enq) => enq(received)
      }
    });
    const withoutRelay = createMachine({
      id: 'parent',
      actors: { form },
      invoke: { src: 'form', id: 'form' }
    });
    const actor = createActor(withoutRelay).start();
    const child = actor.getSnapshot().children.form!;

    expect(_hotSwapActorLogic(actor, withRelay)).toBe(true);
    expect(actor.getSnapshot().children.form).toBe(child);
    child.send({ type: 'submit', email: '' });
    expect(received).toHaveBeenCalledOnce();

    expect(_hotSwapActorLogic(actor, withoutRelay)).toBe(true);
    child.send({ type: 'submit', email: '' });
    expect(received).toHaveBeenCalledOnce();
    actor.stop();
  });

  it('keeps relaying from a restored invoke after an unchanged hot swap', () => {
    const received = vi.fn();
    const parent = createMachine({
      id: 'parent',
      actors: { form },
      invoke: {
        src: 'form',
        id: 'form',
        onRejection: (_, enq) => enq(received)
      }
    });
    const first = createActor(parent).start();
    const persisted = first.getPersistedSnapshot();
    first.stop();
    const restored = restoreActor(parent, persisted).start();

    expect(_hotSwapActorLogic(restored, parent)).toBe(true);
    restored.getSnapshot().children.form!.send({ type: 'submit', email: '' });

    expect(received).toHaveBeenCalledOnce();
    restored.stop();
  });

  it('keeps state inputs on callback-spawned children with rejections', () => {
    const child = createMachine({
      id: 'child',
      schemas: { rejections: { nope: types<void>() } },
      initial: 'ready',
      states: { ready: { id: 'ready' } }
    });
    createMachine({
      actors: { child },
      on: {
        go: (_, enq) => {
          const ref = enq.spawn('child');
          expectTypeOf(ref.getSnapshot().getInputs()).toHaveProperty('ready');
        }
      }
    });
  });

  it('reads invoke onRejection from machine JSON', () => {
    const parent = machineFromJSON(
      {
        id: 'parent',
        initial: 'editing',
        states: {
          editing: {
            invoke: {
              src: 'form',
              id: 'form',
              onRejection: { target: 'blocked' }
            }
          },
          blocked: {}
        }
      },
      { actors: { form } }
    );
    const actor = createActor(parent).start();

    actor.getSnapshot().children.form!.send({ type: 'submit', email: '' });

    expect(actor.getSnapshot().value).toBe('blocked');
    actor.stop();
  });
});
