import {
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  ManagedRuntime,
  Option,
  Schema,
  Scope,
  Stream
} from 'effect';
import {
  ActorStoppedError,
  createActor,
  createMachine,
  initialTransition,
  setup,
  transition,
  types,
  type StandardSchemaV1
} from 'xstate';
import { standardSchemaValidator } from 'xstate/validation';
import {
  EffectFailure,
  causeFromError,
  createEffectActor,
  createEffectLogic,
  createEffectEventStreamLogic,
  createEffectStreamLogic,
  setupEffect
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

/**
 * Runs a value through a converted schema with the Standard Schema interface
 * XState validates against, and reports whether the schema rejected it.
 */
const rejects = (schema: StandardSchemaV1, value: unknown): boolean => {
  const result = schema['~standard'].validate(value);
  if (result instanceof Promise) {
    throw new Error('Expected a synchronous schema');
  }
  return !!result.issues;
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

describe('@xstate/effect', () => {
  it('uses registered Effect action keys in transition descriptors', () => {
    const machine = setupEffect({
      actions: {
        track: () => Effect.void,
        'record-metric': () => Effect.void
      }
    }).createMachine({
      on: {
        Ping: ({ actions }, enq) => {
          enq(actions.track);
          enq(actions['record-metric']);
        }
      }
    });
    const [snapshot] = initialTransition(machine);
    const [, effects] = transition(machine, snapshot, { type: 'Ping' });

    expect(
      effects
        .filter((effect) => effect.kind === 'action')
        .map((effect) => effect.type)
    ).toEqual(['track', 'record-metric']);
  });

  it('accepts Effect schemas in setupEffect with full type inference', async () => {
    const effectSetup = setupEffect({
      schemas: {
        context: Schema.Struct({ count: Schema.Number }),
        events: {
          ADD: Schema.Struct({ value: Schema.Number }),
          RESET: types<{}>()
        }
      }
    });
    const machine = effectSetup.createMachine({
      context: { count: 0 },
      initial: 'active',
      states: {
        active: {
          on: {
            ADD: ({ context, event }) => {
              context.count satisfies number;
              event.value satisfies number;
              return { context: { count: context.count + event.value } };
            },
            RESET: { context: { count: 0 } }
          }
        }
      }
    });

    const actor = await runScoped(createEffectActor(machine));
    actor.send({ type: 'ADD', value: 3 });
    const sendInvalidEvent = () => {
      // @ts-expect-error -- Effect schemas constrain event payloads
      actor.send({ type: 'ADD', value: 'invalid' });
    };
    void sendInvalidEvent;
    await until(() => actor.getSnapshot().context.count === 3);

    expect(actor.getSnapshot().context).toEqual({ count: 3 });
  });

  it('validates converted context and event schemas at runtime', async () => {
    const machine = setupEffect({
      validator: standardSchemaValidator(),
      schemas: {
        context: Schema.Struct({ count: Schema.Number }),
        events: { ADD: Schema.Struct({ value: Schema.Number }) }
      }
    }).createMachine({
      context: { count: 0 },
      on: {
        ADD: ({ context, event }) => ({
          context: { count: context.count + event.value }
        })
      }
    });
    const actor = await runScoped(createEffectActor(machine));

    actor.send({ type: 'ADD', value: 2 });
    await until(() => actor.getSnapshot().context.count === 2);

    // The converted event schema is what runtime validation asserts against,
    // so an invalid payload is rejected instead of transitioning. A second
    // valid event, processed after it, proves the invalid one was dropped.
    actor.send({ type: 'ADD', value: 'invalid' } as any);
    actor.send({ type: 'ADD', value: 1 });
    await until(() => actor.getSnapshot().context.count === 3);
    expect(actor.getSnapshot().context).toEqual({ count: 3 });

    const invalidContext = setupEffect({
      validator: standardSchemaValidator(),
      schemas: { context: Schema.Struct({ count: Schema.Number }) }
    }).createMachine({ context: { count: 'invalid' } as any });

    expect(() => initialTransition(invalidContext)).toThrow('Invalid context');
  });

  it('accepts Effect schemas when extending setupEffect', async () => {
    const effectSetup = setupEffect({
      schemas: {
        context: Schema.Struct({ count: Schema.Number })
      }
    }).extend({
      schemas: {
        events: {
          ADD: Schema.Struct({ value: Schema.Number })
        }
      },
      guards: {
        canAdd: ({ context, event }) => {
          context.count satisfies number;
          event.value satisfies number;
          return event.value > 0;
        }
      }
    });
    const machine = effectSetup.createMachine({
      context: { count: 0 },
      on: {
        ADD: {
          context: ({ context, event }) => ({
            count: context.count + event.value
          })
        }
      }
    });
    const actor = await runScoped(createEffectActor(machine));

    actor.send({ type: 'ADD', value: 2 });
    await until(() => actor.getSnapshot().context.count === 2);

    expect(actor.getSnapshot().context).toEqual({ count: 2 });
    expect(rejects(effectSetup.schemas.events.ADD, { value: 'invalid' })).toBe(
      true
    );
  });

  it('merges replies and rejections schemas through setupEffect.extend', async () => {
    const extended = setupEffect({
      schemas: {
        events: {
          ping: Schema.Struct({}),
          status: Schema.Struct({}),
          version: Schema.Struct({}),
          attemptDenied: Schema.Struct({}),
          attemptThrottled: Schema.Struct({}),
          attemptPolicy: Schema.Struct({})
        },
        replies: {
          ping: Schema.Struct({ pong: Schema.Boolean }),
          version: Schema.Struct({ major: Schema.Number })
        },
        rejections: {
          denied: Schema.Struct({ reason: Schema.String }),
          policy: Schema.Struct({ code: Schema.Number })
        }
      }
    }).extend({
      schemas: {
        replies: {
          status: Schema.Struct({ ok: Schema.Boolean }),
          version: Schema.Struct({ tag: Schema.String })
        },
        rejections: {
          throttled: Schema.Struct({ retryAfter: Schema.Number }),
          policy: Schema.Struct({ name: Schema.String })
        }
      }
    });

    const machine = extended.createMachine({
      on: {
        ping: ({ event }, enq) => {
          if (false) {
            // @ts-expect-error -- base reply schema constrains reply payload
            enq.reply(event.replyTo, { pong: 'no' });
          }
          enq.reply(event.replyTo, { pong: true });
        },
        status: ({ event }, enq) => {
          if (false) {
            // @ts-expect-error -- extended reply schema constrains reply payload
            enq.reply(event.replyTo, { ok: 1 });
          }
          enq.reply(event.replyTo, { ok: true });
        },
        version: ({ event }, enq) => {
          if (false) {
            // @ts-expect-error -- overridden reply schema uses extension type
            enq.reply(event.replyTo, { major: 1 });
          }
          enq.reply(event.replyTo, { tag: 'v2' });
        },
        attemptDenied: ({ reject }) => {
          if (false) {
            // @ts-expect-error -- base rejection schema constrains rejection payload
            return reject([{ type: 'denied', reason: 1 }]);
          }
          return reject([{ type: 'denied', reason: 'no' }]);
        },
        attemptThrottled: ({ reject }) => {
          if (false) {
            // @ts-expect-error -- extended rejection schema constrains rejection payload
            return reject([{ type: 'throttled', retryAfter: 'soon' }]);
          }
          if (false) {
            // @ts-expect-error -- undeclared rejection types are rejected
            return reject([{ type: 'unknown' }]);
          }
          return reject([{ type: 'throttled', retryAfter: 5 }]);
        },
        attemptPolicy: ({ reject }) => {
          if (false) {
            // @ts-expect-error -- overridden rejection schema uses extension type
            return reject([{ type: 'policy', code: 1 }]);
          }
          return reject([{ type: 'policy', name: 'strict' }]);
        }
      }
    });

    const actor = createActor(machine).start();
    const pingReply = await actor.ask({ type: 'ping' });
    pingReply.pong satisfies boolean;
    expect(pingReply).toEqual({ pong: true });

    const statusReply = await actor.ask({ type: 'status' });
    statusReply.ok satisfies boolean;
    expect(statusReply).toEqual({ ok: true });

    const versionReply = await actor.ask({ type: 'version' });
    versionReply.tag satisfies string;
    expect(versionReply).toEqual({ tag: 'v2' });

    expect(actor.getSnapshot().check({ type: 'attemptDenied' })).toEqual({
      status: 'rejected',
      rejections: [
        expect.objectContaining({
          reasons: [{ type: 'denied', reason: 'no' }]
        })
      ]
    });
    expect(actor.getSnapshot().check({ type: 'attemptThrottled' })).toEqual({
      status: 'rejected',
      rejections: [
        expect.objectContaining({
          reasons: [{ type: 'throttled', retryAfter: 5 }]
        })
      ]
    });
    expect(actor.getSnapshot().check({ type: 'attemptPolicy' })).toEqual({
      status: 'rejected',
      rejections: [
        expect.objectContaining({
          reasons: [{ type: 'policy', name: 'strict' }]
        })
      ]
    });
    actor.stop();

    expect(rejects(extended.schemas.replies.ping, { pong: 'no' })).toBe(true);
    expect(rejects(extended.schemas.replies.ping, { pong: true })).toBe(false);
    expect(rejects(extended.schemas.replies.status, { ok: 1 })).toBe(true);
    expect(rejects(extended.schemas.replies.version, { major: 1 })).toBe(true);
    expect(rejects(extended.schemas.replies.version, { tag: 'v2' })).toBe(
      false
    );
    expect(rejects(extended.schemas.rejections.denied, { reason: 1 })).toBe(
      true
    );
    expect(rejects(extended.schemas.rejections.denied, { reason: 'no' })).toBe(
      false
    );
    expect(
      rejects(extended.schemas.rejections.throttled, { retryAfter: 'soon' })
    ).toBe(true);
    expect(rejects(extended.schemas.rejections.policy, { code: 1 })).toBe(true);
    expect(
      rejects(extended.schemas.rejections.policy, { name: 'strict' })
    ).toBe(false);
  });

  it('rejects transforming reply schemas and allows transforming rejection schemas with a validator', () => {
    const validated = setupEffect({
      validator: standardSchemaValidator()
    });
    const transformingReplies = setupEffect({
      schemas: {
        replies: { ping: Schema.NumberFromString }
      }
    });

    if (false) {
      setupEffect({
        validator: standardSchemaValidator(),
        schemas: {
          replies: {
            // @ts-expect-error -- runtime validation rejects transforming reply schemas
            ping: Schema.NumberFromString
          }
        }
      });

      validated.extend({
        schemas: {
          replies: {
            // @ts-expect-error -- inherited runtime validation rejects transforming reply schemas
            ping: Schema.NumberFromString
          }
        }
      });

      // @ts-expect-error -- validation cannot be installed over a transforming reply schema
      transformingReplies.extend({ validator: standardSchemaValidator() });
    }

    validated.extend({
      validator: undefined,
      schemas: { replies: { ping: Schema.NumberFromString } }
    });

    validated.extend({
      schemas: {
        rejections: {
          blocked: Schema.Struct({ count: Schema.NumberFromString })
        }
      }
    });

    const directRejectionMachine = setupEffect({
      validator: standardSchemaValidator(),
      schemas: {
        rejections: {
          blocked: Schema.Struct({ count: Schema.NumberFromString })
        }
      }
    }).createMachine({
      on: {
        go: ({ reject }) => {
          if (false) {
            // @ts-expect-error -- rejection payloads are validated against schema input
            return reject([{ type: 'blocked', count: 1 }]);
          }
          return reject([{ type: 'blocked', count: '1' }]);
        }
      }
    });
    const directActor = createActor(directRejectionMachine).start();
    expect(directActor.getSnapshot().check({ type: 'go' }).status).toBe(
      'rejected'
    );
    directActor.stop();

    const extendedRejectionMachine = setupEffect({
      schemas: {
        rejections: {
          blocked: Schema.Struct({ count: Schema.NumberFromString })
        }
      }
    })
      .extend({ validator: standardSchemaValidator() })
      .createMachine({
        on: {
          go: ({ reject }) => {
            if (false) {
              // @ts-expect-error -- extended rejection payloads are validated against schema input
              return reject([{ type: 'blocked', count: 1 }]);
            }
            return reject([{ type: 'blocked', count: '1' }]);
          }
        }
      });
    const extendedActor = createActor(extendedRejectionMachine).start();
    expect(extendedActor.getSnapshot().check({ type: 'go' }).status).toBe(
      'rejected'
    );
    extendedActor.stop();
  });

  it('validates converted Effect reply schemas at runtime', async () => {
    const machine = setupEffect({
      validator: standardSchemaValidator(),
      schemas: {
        events: {
          valid: Schema.Struct({}),
          invalid: Schema.Struct({})
        },
        replies: {
          valid: Schema.Struct({ answer: Schema.Number }),
          invalid: Schema.Struct({ answer: Schema.Number })
        }
      }
    }).createMachine({
      on: {
        valid: ({ event }, enq) => {
          enq.reply(event.replyTo, { answer: 42 });
        },
        invalid: ({ event }, enq) => {
          enq.reply(event.replyTo, { answer: 'nope' } as any);
        }
      }
    });

    const validActor = createActor(machine).start();
    expect(await validActor.ask({ type: 'valid' })).toEqual({ answer: 42 });
    validActor.stop();

    const invalidActor = createActor(machine);
    invalidActor.subscribe({ error: () => {} });
    invalidActor.start();

    const error = await invalidActor
      .ask({ type: 'invalid' })
      .catch((err) => err);

    expect(error).toBeInstanceOf(ActorStoppedError);
    expect(error.cause).toMatchObject({
      name: 'ActorValidationError',
      boundary: 'reply'
    });
  });

  it('preserves runtime validation compatibility through setupEffect.extend', () => {
    const validated = setupEffect({
      validator: standardSchemaValidator()
    });
    const incompatibleSchemas = setupEffect({
      schemas: { input: Schema.NumberFromString }
    });
    const incompatibleStates = setupEffect({
      states: {
        loading: { schemas: { input: Schema.NumberFromString } }
      }
    });

    if (false) {
      validated.extend({
        schemas: {
          // @ts-expect-error -- extended schemas inherit runtime validation
          input: Schema.NumberFromString
        }
      });

      // @ts-expect-error -- validation cannot be installed over a transforming schema
      incompatibleSchemas.extend({ validator: standardSchemaValidator() });

      // @ts-expect-error -- inherited state schemas must also be compatible
      incompatibleStates.extend({ validator: standardSchemaValidator() });
    }

    validated.extend({
      validator: undefined,
      schemas: { input: Schema.NumberFromString }
    });
  });

  it('preserves Effect action requirements when extending setupEffect', () => {
    const Audit = Context.Service<{ record: () => void }>('Audit');
    const machine = setupEffect()
      .extend({
        actions: {
          audit: (_args) =>
            Audit.use((audit) => Effect.sync(() => audit.record()))
        }
      })
      .createMachine({
        on: {
          AUDIT: (args, enq) => enq(args.actions.audit, args)
        }
      });
    const runWithoutAudit = () => {
      // @ts-expect-error -- extended Effect actions contribute requirements
      runScoped(createEffectActor(machine));
    };

    void runWithoutAudit;
  });

  it('converts nested Effect state schemas', () => {
    const effectSetup = setupEffect({
      states: {
        running: {
          schemas: {
            input: Schema.Struct({ timeout: Schema.Number })
          },
          states: {
            retrying: {
              schemas: {
                context: Schema.Struct({ attempt: Schema.Number })
              }
            }
          }
        }
      }
    });

    expect(rejects(effectSetup.states.running.schemas!.input!, {})).toBe(true);
    expect(
      rejects(effectSetup.states.running.schemas!.input!, { timeout: 5 })
    ).toBe(false);
    expect(
      rejects(effectSetup.states.running.states!.retrying.schemas!.context!, {
        attempt: 'no'
      })
    ).toBe(true);
  });

  it('converts Effect schemas in every setup schema map', () => {
    const effectSetup = setupEffect({
      schemas: {
        internalEvents: {
          TICK: Schema.Struct({ count: Schema.Number })
        },
        actions: {
          track: { params: Schema.Struct({ key: Schema.String }) }
        },
        guards: {
          hasAccess: { params: Schema.Struct({ role: Schema.String }) }
        },
        emitted: {
          changed: Schema.Struct({ value: Schema.Number })
        },
        rejections: {
          denied: Schema.Struct({ reason: Schema.String })
        },
        replies: {
          ping: Schema.Struct({ pong: Schema.Boolean })
        },
        meta: Schema.Struct({ label: Schema.String }),
        tags: Schema.Literals(['active']),
        children: {
          child: Schema.Unknown
        }
      }
    });

    expect(
      rejects(effectSetup.schemas.internalEvents.TICK, { count: 'no' })
    ).toBe(true);
    expect(rejects(effectSetup.schemas.actions.track.params, { key: 1 })).toBe(
      true
    );
    expect(
      rejects(effectSetup.schemas.guards.hasAccess.params, { role: 1 })
    ).toBe(true);
    expect(rejects(effectSetup.schemas.emitted.changed, { value: 'no' })).toBe(
      true
    );
    expect(rejects(effectSetup.schemas.rejections.denied, { reason: 1 })).toBe(
      true
    );
    expect(rejects(effectSetup.schemas.replies.ping, { pong: 'no' })).toBe(
      true
    );
    expect(rejects(effectSetup.schemas.meta, { label: 1 })).toBe(true);
    expect(rejects(effectSetup.schemas.tags, 'inactive')).toBe(true);
    // `Schema.Unknown` accepts anything; converting it must not change that.
    expect(rejects(effectSetup.schemas.children.child, 'anything')).toBe(false);
  });

  it('preserves __proto__ schema and state keys while converting', () => {
    const effectSetup = setupEffect({
      schemas: {
        events: { ['__proto__']: Schema.String }
      },
      states: {
        ['__proto__']: {
          schemas: { input: Schema.String }
        }
      }
    });

    expect(Object.hasOwn(effectSetup.schemas.events, '__proto__')).toBe(true);
    expect(rejects(effectSetup.schemas.events['__proto__'], 42)).toBe(true);
    expect(Object.hasOwn(effectSetup.states, '__proto__')).toBe(true);
    expect(rejects(effectSetup.states['__proto__'].schemas!.input!, 42)).toBe(
      true
    );
  });

  it('uses converted Effect schemas with XState runtime validation', () => {
    const machine = setupEffect({
      validator: standardSchemaValidator(),
      schemas: {
        input: Schema.Struct({ count: Schema.Number })
      }
    }).createMachine({
      context: ({ input }) => ({ count: input.count })
    });

    expect(() =>
      initialTransition(machine, { count: 'invalid' } as any)
    ).toThrow('Invalid input');
  });

  it('reports asynchronous Effect schemas as unsupported by runtime validation', () => {
    const asyncString = Schema.String.pipe(
      Schema.catchDecoding(() =>
        Effect.delay(Effect.succeed(Option.some('fallback')), 1)
      )
    );
    const machine = setupEffect({
      validator: standardSchemaValidator(),
      schemas: { input: asyncString }
    }).createMachine({});

    expect(() => initialTransition(machine, 42 as any)).toThrow(
      'Async schema validation is unsupported for input'
    );
  });

  it('rejects transforming Effect schemas when runtime validation is enabled', () => {
    const invalidSetup = () =>
      setupEffect({
        validator: standardSchemaValidator(),
        schemas: {
          // @ts-expect-error -- XState validation asserts values but does not transform them
          input: Schema.NumberFromString
        }
      });
    const invalidLogic = () =>
      createEffectLogic({
        // @ts-expect-error -- XState validation asserts values but does not transform them
        validator: standardSchemaValidator(),
        schemas: {
          input: Schema.NumberFromString
        },
        effect: ({ input }: { input: number }) => Effect.succeed(input)
      });

    void invalidSetup;
    void invalidLogic;
  });

  it('accepts Effect schemas for createEffectLogic input and output', async () => {
    const logic = createEffectLogic({
      schemas: {
        input: Schema.Struct({ id: Schema.String }),
        output: Schema.Struct({ greeting: Schema.String })
      },
      effect: ({ input }) => {
        input.id satisfies string;
        return Effect.succeed({ greeting: `Hello ${input.id}` });
      }
    });

    const actor = await runScoped(
      createEffectActor(logic, { input: { id: '42' } })
    );
    const createWithInvalidInput = () => {
      // @ts-expect-error -- input comes from the Effect schema
      createEffectActor(logic, { input: { id: 42 } });
    };
    void createWithInvalidInput;
    await until(() => actor.getSnapshot().status === 'done');

    actor.getSnapshot().output?.greeting satisfies string | undefined;
    expect(actor.getSnapshot().output).toEqual({ greeting: 'Hello 42' });
  });

  it('rejects invalid createEffectLogic input with XState runtime validation', () => {
    const logic = createEffectLogic({
      validator: standardSchemaValidator(),
      schemas: {
        input: Schema.Struct({ id: Schema.String }),
        output: Schema.Struct({ greeting: Schema.String })
      },
      effect: ({ input }) => Effect.succeed({ greeting: `Hello ${input.id}` })
    });

    expect(() => initialTransition(logic, { id: 42 } as any)).toThrow(
      'Invalid input'
    );
  });

  it('checks createEffectLogic results against the output schema', () => {
    const invalidLogic = () =>
      createEffectLogic({
        // @ts-expect-error -- the Effect result must match the output schema
        schemas: { output: Schema.String },
        effect: Effect.succeed(42)
      });

    void invalidLogic;
  });

  it('preserves failures and requirements with input and output schemas', () => {
    const Service = Context.Service<{ name: string }>('Service');
    const failure = { code: 'NOT_FOUND' as const };
    const logic = createEffectLogic({
      schemas: {
        input: Schema.Struct({ id: Schema.String }),
        output: Schema.Struct({ name: Schema.String })
      },
      effect: ({ input }) =>
        Service.use((service) =>
          input.id === 'missing'
            ? Effect.fail(failure)
            : Effect.succeed({ name: service.name })
        )
    });
    setup({ actors: { logic } }).createMachine({
      invoke: {
        src: 'logic',
        input: { id: '42' },
        onError: ({ event }) => {
          event.error satisfies EffectFailure<typeof failure>;
          for (const reason of event.error.cause.reasons) {
            if (reason._tag === 'Fail') reason.error.code satisfies 'NOT_FOUND';
          }
          return {};
        }
      }
    });
    const runWithoutService = () => {
      Effect.runPromise(
        // @ts-expect-error -- both-schema actors preserve Effect requirements
        createEffectActor(logic, { input: { id: '42' } })
      );
    };

    void runWithoutService;
  });

  it('infers createEffectLogic output and requirements with only an input schema', () => {
    const Service = Context.Service<{ prefix: string }>('Service');
    const logic = createEffectLogic({
      schemas: {
        input: Schema.Struct({ id: Schema.String })
      },
      effect: ({ input }) =>
        Service.use((service) => Effect.succeed(`${service.prefix}${input.id}`))
    });

    const runWithoutService = () => {
      // @ts-expect-error -- schema inference preserves Effect requirements
      runScoped(createEffectActor(logic, { input: { id: '42' } }));
    };
    void runWithoutService;
  });

  it('accepts a constant Effect with only an input schema', async () => {
    const logic = createEffectLogic({
      schemas: {
        input: Schema.Struct({ id: Schema.String })
      },
      effect: Effect.succeed('ok')
    });
    const actor = await runScoped(
      createEffectActor(logic, { input: { id: '42' } })
    );
    await until(() => actor.getSnapshot().status === 'done');

    expect(actor.getSnapshot().output).toBe('ok');
  });

  it('accepts an output-only Effect schema', async () => {
    const logic = createEffectLogic({
      schemas: { output: Schema.String },
      effect: Effect.succeed('ok')
    });
    const actor = await runScoped(createEffectActor(logic));
    await until(() => actor.getSnapshot().status === 'done');

    actor.getSnapshot().output satisfies string | undefined;
    expect(actor.getSnapshot().output).toBe('ok');
  });

  it('infers actor input with only an output schema', async () => {
    const logic = createEffectLogic({
      schemas: { output: Schema.String },
      effect: ({ input }: { input: number }) => Effect.succeed(String(input))
    });
    const actor = await runScoped(createEffectActor(logic, { input: 42 }));
    await until(() => actor.getSnapshot().status === 'done');

    expect(actor.getSnapshot().output).toBe('42');
  });

  it('validates createEffectLogic schemas when a validator is provided', async () => {
    const logic = createEffectLogic({
      validator: standardSchemaValidator(),
      schemas: { output: Schema.String },
      effect: Effect.succeed('ok')
    });
    const actor = await runScoped(createEffectActor(logic));
    await until(() => actor.getSnapshot().status === 'done');

    expect(actor.getSnapshot().status).toBe('done');
  });

  it('rejects invalid createEffectLogic output with XState runtime validation', async () => {
    let resolve!: (value: number) => void;
    const output = new Promise<number>((done) => {
      resolve = done;
    });
    const logic = createEffectLogic({
      validator: standardSchemaValidator(),
      schemas: { output: Schema.String },
      effect: Effect.promise(() => output) as Effect.Effect<any>
    });
    const errors: unknown[] = [];
    const actor = await runScoped(createEffectActor(logic));
    actor.subscribe({ error: (error) => errors.push(error) });
    resolve(42);
    await until(() => actor.getSnapshot().status === 'error');

    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(EffectFailure);
    expect(Cause.hasDies(actor.getSnapshot().error!.cause)).toBe(true);
  });

  it('runs setupEffect actions inside the host Effect context', async () => {
    interface Audit {
      record: (value: number) => void;
    }
    const Audit = Context.Service<Audit>('Audit');
    const recorded: number[] = [];

    const effectSetup = setupEffect({
      schemas: { context: Schema.Struct({ count: Schema.Number }) },
      actions: {
        audit: ({ context }) =>
          Audit.use((audit) => Effect.sync(() => audit.record(context.count)))
      }
    });
    const machine = effectSetup.createMachine({
      context: { count: 1 },
      initial: 'active',
      states: {
        active: {
          on: {
            AUDIT: (args, enq) => {
              enq(args.actions.audit, args);
            }
          }
        }
      }
    });

    const actor = await runScoped(
      Effect.provideService(createEffectActor(machine), Audit, {
        record: (value) => recorded.push(value)
      })
    );
    const runWithoutAudit = () => {
      // @ts-expect-error -- the actor requires the Audit service
      runScoped(createEffectActor(machine));
    };
    void runWithoutAudit;

    actor.send({ type: 'AUDIT' });
    await until(() => recorded.length === 1);

    expect(recorded).toEqual([1]);
  });

  it('hosts actions with schema-defined arguments in the owning actor', async () => {
    const Audit = Context.Service<{ record: (message: string) => void }>(
      'Audit'
    );
    const recorded: string[] = [];
    const machine = setupEffect({
      schemas: {
        actions: {
          audit: { params: Schema.Struct({ message: Schema.String }) }
        }
      },
      actions: {
        audit: ({ message }) =>
          Audit.use((audit) => Effect.sync(() => audit.record(message)))
      }
    }).createMachine({
      on: {
        AUDIT: (args, enq) =>
          enq(args.actions.audit, { self: args.self, message: 'saved' })
      }
    });
    const actor = await runScoped(
      createEffectActor(machine).pipe(
        Effect.provideService(Audit, {
          record: (message) => recorded.push(message)
        })
      )
    );
    actor.send({ type: 'AUDIT' });
    await until(() => recorded.length === 1);
    expect(recorded).toEqual(['saved']);
  });

  it('uses scoped Layer services while the caller-owned runtime is alive', async () => {
    const Resource = Context.Service<{ value: string }>('Resource');
    let acquired = 0;
    let released = 0;
    let observed: string | undefined;
    const layer = Layer.effect(
      Resource,
      Effect.acquireRelease(
        Effect.sync(() => {
          acquired++;
          return { value: 'scoped' };
        }),
        () =>
          Effect.sync(() => {
            released++;
          })
      )
    );
    const runtime = ManagedRuntime.make(layer);
    const machine = setupEffect({
      actions: {
        read: (_args) =>
          Resource.use((resource) =>
            Effect.sync(() => {
              observed = resource.value;
            })
          )
      }
    }).createMachine({
      on: {
        READ: (args, enq) => enq(args.actions.read, args)
      }
    });

    try {
      const scope = await runtime.runPromise(Scope.make());
      scopes.push(scope);
      const actor = await runtime.runPromise(
        Scope.provide(createEffectActor(machine), scope)
      );

      expect(acquired).toBe(1);
      expect(released).toBe(0);
      actor.send({ type: 'READ' });
      await until(() => observed !== undefined);
      expect(observed).toBe('scoped');

      actor.stop();
      expect(released).toBe(0);
    } finally {
      await runtime.dispose();
    }

    expect(released).toBe(1);
  });

  it('routes failed Effect actions through the machine error transition', async () => {
    const failure = { code: 'AUDIT_FAILED' as const };
    let received: unknown;
    const effectSetup = setupEffect({
      actions: {
        fail: (_args) => Effect.fail(failure)
      }
    });
    const machine = effectSetup.createMachine({
      initial: 'active',
      states: {
        active: {
          on: {
            FAIL: (args, enq) => enq(args.actions.fail, args)
          },
          onError: ({ event }) => {
            received = event.error;
            return { target: 'failed' };
          }
        },
        failed: {}
      }
    });

    const actor = await runScoped(createEffectActor(machine));
    actor.send({ type: 'FAIL' });
    await until(() => actor.getSnapshot().value === 'failed');

    expect(received).toBeInstanceOf(EffectFailure);
    expect(
      Cause.squash((received as EffectFailure<typeof failure>).cause)
    ).toEqual(failure);
  });

  it('invokes an Effect actor and routes success to onDone', async () => {
    const logic = createEffectLogic(Effect.succeed('ok'));
    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: logic,
            onDone: {
              target: 'success',
              context: ({ event }) => ({ result: event.output })
            }
          }
        },
        success: {}
      }
    });

    const actor = await runScoped(createEffectActor(machine));
    await until(() => actor.getSnapshot().value === 'success');

    expect(actor.getSnapshot().context).toEqual({ result: 'ok' });
  });

  it('uses the Effect runtime brand when distinguishing config objects', async () => {
    const directEffect = Object.assign(Effect.succeed('direct'), {
      effect: Effect.succeed('nested')
    });
    const actor = await runScoped(
      createEffectActor(createEffectLogic(directEffect))
    );
    await until(() => actor.getSnapshot().status === 'done');

    expect(actor.getSnapshot().output).toBe('direct');
  });

  it('routes typed Effect failures to onError', async () => {
    const failure = { code: 'NOT_FOUND' as const };
    const logic = createEffectLogic(Effect.fail(failure));
    const machine = createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: logic,
            onError: {
              target: 'failed',
              context: ({ event }) => ({ error: event.error })
            }
          }
        },
        failed: {}
      }
    });

    const actor = await runScoped(createEffectActor(machine));
    await until(() => actor.getSnapshot().value === 'failed');

    expect(actor.getSnapshot().context.error).toBeInstanceOf(EffectFailure);
    expect(Cause.squash(actor.getSnapshot().context.error.cause)).toEqual(
      failure
    );
  });

  it('preserves typed Effect errors through registered v6 actors', () => {
    const failure = { code: 'NOT_FOUND' as const };
    const request = createEffectLogic(Effect.fail(failure));
    const effectSetup = setupEffect({ actors: { request } });
    const machine = effectSetup.createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: {
            src: 'request',
            onError: ({ event }) => {
              const code: 'NOT_FOUND' = Option.getOrThrow(
                Cause.findErrorOption(causeFromError(event.error))
              ).code;
              // @ts-expect-error -- the Effect failure is discriminated
              const other: 'OTHER' = code;
              void other;
              return { target: 'failed' };
            }
          }
        },
        failed: {}
      }
    });

    expect(machine).toBeDefined();
  });

  it('collects requirements from registered Effect actors', () => {
    const Service = Context.Service<{ value: number }>('Service');
    const logic = createEffectLogic(
      Service.use((service) => Effect.succeed(service.value))
    );
    const runWithoutService = () => {
      // @ts-expect-error -- the actor requires Service
      runScoped(createEffectActor(logic));
    };
    void runWithoutService;
    const machine = setup({ actors: { logic } }).createMachine({
      initial: 'pending',
      states: {
        pending: {
          invoke: { src: 'logic' }
        }
      }
    });

    const runWithoutRegisteredService = () => {
      // @ts-expect-error -- the registered actor requires Service
      runScoped(createEffectActor(machine));
    };
    void runWithoutRegisteredService;
  });

  it('rejects running Effect logic through ordinary createActor', () => {
    const actor = createActor(createEffectLogic(Effect.succeed('ok')));
    actor.subscribe({ error: () => {} });
    actor.start();

    expect(actor.getSnapshot().status).toBe('error');
  });

  it('exposes the latest item from an Effect stream and completes', async () => {
    const actor = await runScoped(
      createEffectActor(createEffectStreamLogic(Stream.make(1, 2, 3)))
    );
    await until(() => actor.getSnapshot().status === 'done');

    expect(actor.getSnapshot().context).toBe(3);
  });

  it('infers stream input from the createEffectStreamLogic config form', async () => {
    const logic = createEffectStreamLogic({
      schemas: { input: Schema.Struct({ n: Schema.Number }) },
      stream: ({ input }) => {
        input satisfies { readonly n: number };
        return Stream.make(input.n, input.n + 1);
      }
    });

    const actor = await runScoped(
      createEffectActor(logic, { input: { n: 5 } })
    );
    await until(() => actor.getSnapshot().status === 'done');

    expect(actor.getSnapshot().context).toBe(6);
  });

  it('relays a configured Effect event stream to its parent', async () => {
    const relay = createEffectEventStreamLogic({
      schemas: { input: Schema.Struct({ n: Schema.Number }) },
      stream: ({ input }) => {
        input satisfies { readonly n: number };
        return Stream.make(
          { type: 'VALUE' as const, value: input.n },
          { type: 'VALUE' as const, value: input.n * 2 }
        );
      }
    });
    const machine = setup({
      schemas: { events: { VALUE: types<{ value: number }>() } },
      actors: { relay }
    }).createMachine({
      context: { seen: 0 },
      initial: 'active',
      states: {
        active: {
          invoke: { src: 'relay', input: { n: 3 } },
          on: {
            VALUE: {
              context: ({ context, event }) => ({
                seen: context.seen + event.value
              })
            }
          }
        }
      }
    });

    const actor = await runScoped(createEffectActor(machine));
    await until(() => actor.getSnapshot().context.seen === 9);

    expect(actor.getSnapshot().context).toEqual({ seen: 9 });
  });
});
