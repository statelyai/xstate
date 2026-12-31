import { z } from 'zod';
import {
  ActorRefFrom,
  ActorStoppedError,
  AskTimeoutError,
  EventRejectedError,
  ReplyToken,
  RequestDroppedError,
  SimulatedClock,
  createActor,
  createAsyncLogic,
  createCallbackLogic,
  createMachine,
  setup,
  waitFor
} from '../src';
import { restoreActor } from '../src/persist/index.ts';
import { standardSchemaValidator } from '../src/validation/index.ts';

const reportedUnhandledErrors: unknown[] = [];

// Mocked like errorPrecedence.test.ts because Vitest cannot catch thrown
// errors from reportUnhandledError's macrotask.
vi.mock('../src/reportUnhandledError.ts', () => ({
  reportUnhandledError: (err: unknown) => {
    reportedUnhandledErrors.push(err);
  }
}));

beforeEach(() => {
  reportedUnhandledErrors.length = 0;
});

afterEach(() => {
  const errors = reportedUnhandledErrors.splice(0);
  expect(errors).toEqual([]);
});

const answerMachine = createMachine({
  schemas: {
    events: {
      getAnswer: z.object({ question: z.string() }),
      ping: z.object({})
    },
    replies: { getAnswer: z.object({ answer: z.number() }) }
  },
  on: {
    getAnswer: ({ event }, enq) => {
      enq.reply(event.replyTo, { answer: event.question.length });
    }
  }
});

describe('actor.ask', () => {
  it('works with setup(...)', async () => {
    const machine = setup({
      schemas: {
        events: { getAnswer: z.object({ question: z.string() }) },
        replies: { getAnswer: z.object({ answer: z.number() }) }
      }
    }).createMachine({
      on: {
        getAnswer: ({ event }, enq) => {
          enq.reply(event.replyTo, { answer: event.question.length });
        }
      }
    });
    const actor = createActor(machine).start();

    const result = await actor.ask({ type: 'getAnswer', question: 'life' });

    result satisfies { answer: number };
    // @ts-expect-error
    result satisfies { answer: string };
    expect(result).toEqual({ answer: 4 });
  });

  it('accepts plain send without replyTo; enq.reply then does nothing', () => {
    const deadLetters: unknown[] = [];
    const errors: unknown[] = [];
    const actor = createActor(answerMachine, {
      onRejectedEvent: (r) => deadLetters.push(r)
    });
    actor.subscribe({ error: (e) => errors.push(e) });
    actor.start();

    // Fire-and-forget: `replyTo` is optional in `send`.
    actor.send({ type: 'getAnswer', question: 'life' });

    expect(errors).toEqual([]);
    expect(deadLetters).toEqual([]);
    expect(actor.getSnapshot().status).toBe('active');
  });

  it('resolves with the reply', async () => {
    const actor = createActor(answerMachine).start();

    const result = await actor.ask({ type: 'getAnswer', question: 'life' });

    result satisfies { answer: number };
    // @ts-expect-error
    result satisfies { answer: string };
    expect(result).toEqual({ answer: 4 });
  });

  it('only accepts events declared in schemas.replies', () => {
    const actor = createActor(answerMachine);
    // @ts-expect-error `ping` has no reply schema
    void actor.ask({ type: 'ping' }).catch(() => {});
  });

  it('types the reply value', () => {
    createMachine({
      schemas: {
        events: { getAnswer: z.object({}) },
        replies: { getAnswer: z.object({ answer: z.number() }) }
      },
      on: {
        getAnswer: ({ event }, enq) => {
          // @ts-expect-error
          enq.reply(event.replyTo, { answer: 'nope' });
        }
      }
    });
  });

  it('answers from a later transition with a token stored in context', async () => {
    const loader = createCallbackLogic<{ type: 'noop' }, { query: string }>(
      ({ sendBack, input }) => {
        const id = setTimeout(
          () => sendBack({ type: 'loaded', items: [input.query, input.query] }),
          10
        );
        return () => clearTimeout(id);
      }
    );

    const machine = createMachine({
      schemas: {
        context: z.object({
          query: z.string(),
          pending: z.custom<ReplyToken<{ count: number }>>().optional()
        }),
        events: {
          search: z.object({ query: z.string() }),
          loaded: z.object({ items: z.array(z.string()) })
        },
        replies: { search: z.object({ count: z.number() }) }
      },
      context: { query: '', pending: undefined },
      initial: 'idle',
      states: {
        idle: {
          on: {
            search: ({ event }) => ({
              target: 'loading',
              context: { query: event.query, pending: event.replyTo }
            })
          }
        },
        loading: {
          invoke: {
            src: loader,
            input: ({ context }) => ({ query: context.query })
          },
          on: {
            loaded: ({ context, event }, enq) => {
              if (context.pending) {
                enq.reply(context.pending, { count: event.items.length });
              }
              return {
                target: 'idle',
                context: { ...context, pending: undefined }
              };
            }
          }
        }
      }
    });

    const actor = createActor(machine).start();
    const result = await actor.ask({ type: 'search', query: 'milk' });

    expect(result).toEqual({ count: 2 });
    expect(actor.getSnapshot().value).toBe('idle');
  });

  it('resolves after the state change is committed', async () => {
    const machine = createMachine({
      schemas: {
        events: { go: z.object({}) },
        replies: { go: z.object({}) }
      },
      initial: 'a',
      states: {
        a: {
          on: {
            go: ({ event }, enq) => {
              enq.reply(event.replyTo, {});
              return { target: 'b' };
            }
          }
        },
        b: {}
      }
    });
    const actor = createActor(machine).start();

    await actor.ask({ type: 'go' });

    expect(actor.getSnapshot().value).toBe('b');
  });

  it('rejects with EventRejectedError when the event is not accepted', async () => {
    const machine = createMachine({
      schemas: {
        events: { go: z.object({}) },
        replies: { go: z.object({}) }
      },
      initial: 'a',
      states: {
        a: {},
        b: {
          on: { go: ({ event }, enq) => enq.reply(event.replyTo, {}) }
        }
      }
    });
    const actor = createActor(machine).start();

    await expect(actor.ask({ type: 'go' })).rejects.toBeInstanceOf(
      EventRejectedError
    );
  });

  it('passes reject(...) reasons on EventRejectedError', async () => {
    const machine = createMachine({
      schemas: {
        events: { withdraw: z.object({ amount: z.number() }) },
        replies: { withdraw: z.object({ balance: z.number() }) },
        rejections: { insufficientFunds: z.object({}) }
      },
      on: {
        withdraw: ({ event, reject }, enq) => {
          if (event.amount > 10) {
            return reject([{ type: 'insufficientFunds' }]);
          }
          enq.reply(event.replyTo, { balance: 10 - event.amount });
        }
      }
    });
    const actor = createActor(machine).start();

    const error = await actor
      .ask({ type: 'withdraw', amount: 100 })
      .catch((e) => e);

    expect(error).toBeInstanceOf(EventRejectedError);
    expect(error.rejections).toEqual([{ type: 'insufficientFunds' }]);
    expect(await actor.ask({ type: 'withdraw', amount: 4 })).toEqual({
      balance: 6
    });
  });

  it('rejects with ActorStoppedError when the actor stops before replying', async () => {
    const machine = createMachine({
      schemas: {
        events: { wait: z.object({}) },
        replies: { wait: z.object({}) }
      },
      on: { wait: () => ({}) }
    });
    const actor = createActor(machine).start();

    const promise = actor.ask({ type: 'wait' });
    actor.stop();

    await expect(promise).rejects.toBeInstanceOf(ActorStoppedError);
  });

  it('rejects with ActorStoppedError when the actor finishes before replying', async () => {
    const machine = createMachine({
      schemas: {
        events: { finish: z.object({}) },
        replies: { finish: z.object({}) }
      },
      initial: 'a',
      states: {
        a: { on: { finish: { target: 'done' } } },
        done: { type: 'final' }
      }
    });
    const actor = createActor(machine).start();

    await expect(actor.ask({ type: 'finish' })).rejects.toBeInstanceOf(
      ActorStoppedError
    );
  });

  it('rejects with AskTimeoutError and turns a late reply into a dead letter', async () => {
    const clock = new SimulatedClock();
    const machine = createMachine({
      schemas: {
        context: z.object({
          pending: z.custom<ReplyToken<{}>>().optional()
        }),
        events: {
          wait: z.object({}),
          answer: z.object({})
        },
        replies: { wait: z.object({}) }
      },
      context: { pending: undefined },
      on: {
        wait: ({ event }) => ({ context: { pending: event.replyTo } }),
        answer: ({ context }, enq) => {
          enq.reply(context.pending!, {});
        }
      }
    });
    const deadLetters: unknown[] = [];
    const actor = createActor(machine, {
      clock,
      onRejectedEvent: (r) => deadLetters.push(r)
    }).start();

    const promise = actor.ask({ type: 'wait' }, { timeout: 100 });
    clock.increment(100);

    await expect(promise).rejects.toBeInstanceOf(AskTimeoutError);

    actor.send({ type: 'answer' });
    expect(deadLetters).toEqual([
      expect.objectContaining({
        reason: 'missingTarget',
        event: expect.objectContaining({ type: 'xstate.reply' })
      })
    ]);
  });

  it('rejects with the abort reason when the signal aborts', async () => {
    const machine = createMachine({
      schemas: {
        events: { wait: z.object({}) },
        replies: { wait: z.object({}) }
      },
      on: { wait: () => ({}) }
    });
    const actor = createActor(machine).start();
    const controller = new AbortController();

    const promise = actor.ask({ type: 'wait' }, { signal: controller.signal });
    controller.abort(new Error('cancelled'));

    await expect(promise).rejects.toThrow('cancelled');
  });

  it('keeps concurrent asks apart', async () => {
    const actor = createActor(answerMachine).start();

    const results = await Promise.all([
      actor.ask({ type: 'getAnswer', question: 'a' }),
      actor.ask({ type: 'getAnswer', question: 'abc' })
    ]);

    expect(results).toEqual([{ answer: 1 }, { answer: 3 }]);
  });

  it('models domain failures as reply values', async () => {
    const machine = createMachine({
      schemas: {
        events: { withdraw: z.object({ amount: z.number() }) },
        replies: {
          withdraw: z.discriminatedUnion('ok', [
            z.object({ ok: z.literal(true), balance: z.number() }),
            z.object({ ok: z.literal(false), reason: z.string() })
          ])
        }
      },
      on: {
        withdraw: ({ event }, enq) => {
          enq.reply(
            event.replyTo,
            event.amount > 10
              ? { ok: false, reason: 'insufficient funds' }
              : { ok: true, balance: 10 - event.amount }
          );
        }
      }
    });
    const actor = createActor(machine).start();

    const result = await actor.ask({ type: 'withdraw', amount: 20 });

    if (!result.ok) {
      result.reason satisfies string;
    }
    expect(result).toEqual({ ok: false, reason: 'insufficient funds' });
  });

  it('validates the reply value against its schema with a validator', async () => {
    const machine = setup({
      validator: standardSchemaValidator(),
      schemas: {
        events: { getAnswer: z.object({}) },
        replies: { getAnswer: z.object({ answer: z.number() }) }
      }
    }).createMachine({
      on: {
        getAnswer: ({ event }, enq) => {
          enq.reply(event.replyTo, { answer: 'nope' } as any);
        }
      }
    });
    const actor = createActor(machine);
    actor.subscribe({ error: () => {} });
    actor.start();

    const error = await actor.ask({ type: 'getAnswer' }).catch((e) => e);

    expect(error).toBeInstanceOf(ActorStoppedError);
    expect(error.cause).toMatchObject({
      name: 'ActorValidationError',
      boundary: 'reply'
    });
  });
});

// Each test names the issue, discussion or prior-art pattern it covers.
// See docs/ask.md for the API and the PR description for the research notes.
describe('ask: use cases and prior art', () => {
  const pendingMachine = createMachine({
    schemas: {
      context: z.object({
        pending: z.custom<ReplyToken<{ value: string }>>().optional()
      }),
      events: {
        request: z.object({ value: z.string() }),
        finish: z.object({})
      },
      replies: { request: z.object({ value: z.string() }) }
    },
    context: { pending: undefined },
    on: {
      // Overwrites any pending token without answering it.
      request: ({ event }) => ({ context: { pending: event.replyTo } }),
      finish: ({ context }, enq) => {
        if (context.pending) enq.reply(context.pending, { value: 'done' });
        return { context: { pending: undefined } };
      }
    }
  });

  it('rejects an overwritten request with RequestDroppedError (prototype "superseded" case)', async () => {
    const actor = createActor(pendingMachine).start();

    const first = actor.ask({ type: 'request', value: 'a' });
    const second = actor.ask({ type: 'request', value: 'b' });
    const firstError = first.catch((e) => e);
    await Promise.resolve();
    actor.send({ type: 'finish' });

    expect(await firstError).toBeInstanceOf(RequestDroppedError);
    expect(await second).toEqual({ value: 'done' });
  });

  it('rejects a request the machine handles without keeping or answering it', async () => {
    const machine = createMachine({
      schemas: {
        events: { forget: z.object({}) },
        replies: { forget: z.object({}) }
      },
      on: { forget: () => ({}) }
    });
    const actor = createActor(machine).start();

    await expect(actor.ask({ type: 'forget' })).rejects.toBeInstanceOf(
      RequestDroppedError
    );
  });

  it('can turn drop detection off (Akka/Erlang: a dropped request only times out)', async () => {
    const clock = new SimulatedClock();
    const actor = createActor(pendingMachine, { clock }).start();

    const first = actor
      .ask(
        { type: 'request', value: 'a' },
        { detectDrop: false, timeout: 1000 }
      )
      .catch((e) => e);
    actor.ask({ type: 'request', value: 'b' }).catch(() => {});
    await Promise.resolve();
    clock.increment(1000);

    expect(await first).toBeInstanceOf(AskTimeoutError);
  });

  it('answers queued requests in order (Erlang gen_statem postpone)', async () => {
    const machine = createMachine({
      schemas: {
        context: z.object({
          queue: z.array(z.custom<ReplyToken<{ position: number }>>())
        }),
        events: {
          enqueue: z.object({}),
          drain: z.object({})
        },
        replies: { enqueue: z.object({ position: z.number() }) }
      },
      context: { queue: [] },
      on: {
        enqueue: ({ context, event }) => ({
          context: { queue: [...context.queue, event.replyTo] }
        }),
        drain: ({ context }, enq) => {
          context.queue.forEach((token, position) =>
            enq.reply(token, { position })
          );
          return { context: { queue: [] } };
        }
      }
    });
    const actor = createActor(machine).start();

    const asks = [
      actor.ask({ type: 'enqueue' }),
      actor.ask({ type: 'enqueue' }),
      actor.ask({ type: 'enqueue' })
    ];
    await Promise.resolve();
    actor.send({ type: 'drain' });

    expect(await Promise.all(asks)).toEqual([
      { position: 0 },
      { position: 1 },
      { position: 2 }
    ]);
  });

  it('keeps the token across eventless transitions (#2861: respond lost after `always`)', async () => {
    const machine = createMachine({
      schemas: {
        context: z.object({
          pending: z.custom<ReplyToken<{ route: string }>>().optional()
        }),
        events: { go: z.object({}) },
        replies: { go: z.object({ route: z.string() }) }
      },
      context: { pending: undefined },
      initial: 'idle',
      states: {
        idle: {
          on: {
            go: ({ event }) => ({
              target: 'routing',
              context: { pending: event.replyTo }
            })
          }
        },
        routing: { always: { target: 'handled' } },
        handled: {
          entry: ({ context }, enq) => {
            enq.reply(context.pending!, { route: 'handled' });
          }
        }
      }
    });
    const actor = createActor(machine).start();

    expect(await actor.ask({ type: 'go' })).toEqual({ route: 'handled' });
  });

  it('answers from invoke onDone with the token in state input (discussion #5461)', async () => {
    const exchange = createAsyncLogic({
      schemas: { input: z.object({ code: z.string() }) },
      run: async ({ input }) => `token-for-${input.code}`
    });
    const s = setup({
      actors: { exchange },
      schemas: {
        events: { login: z.object({ code: z.string() }) },
        replies: { login: z.object({ token: z.string() }) }
      },
      states: {
        idle: {},
        exchanging: {
          schemas: {
            input: z.object({
              code: z.string(),
              replyTo: z.custom<ReplyToken<{ token: string }>>().optional()
            })
          }
        }
      }
    });
    const machine = s.createMachine({
      initial: 'idle',
      states: {
        idle: {
          on: {
            login: ({ event }) => ({
              target: 'exchanging',
              input: { code: event.code, replyTo: event.replyTo }
            })
          }
        },
        exchanging: {
          invoke: {
            src: 'exchange',
            input: ({ input }) => ({ code: input.code }),
            onDone: ({ event, input }, enq) => {
              enq.reply(input.replyTo, { token: event.output });
              return { target: 'idle' };
            }
          }
        }
      }
    });
    const actor = createActor(machine).start();

    expect(await actor.ask({ type: 'login', code: 'abc' })).toEqual({
      token: 'token-for-abc'
    });
  });

  it('lets a per-request child answer (Akka per-session child actor)', async () => {
    const worker = createMachine({
      schemas: {
        input: z.object({
          n: z.number(),
          replyTo: z.custom<ReplyToken<{ square: number }>>().optional()
        }),
        context: z.object({
          n: z.number(),
          replyTo: z.custom<ReplyToken<{ square: number }>>().optional()
        })
      },
      context: ({ input }) => input,
      initial: 'working',
      states: {
        working: {
          after: {
            10: ({ context }, enq) => {
              enq.reply(context.replyTo, { square: context.n * context.n });
              return { target: 'done' };
            }
          }
        },
        done: { type: 'final' }
      }
    });
    const machine = createMachine({
      schemas: {
        events: { square: z.object({ n: z.number() }) },
        replies: { square: z.object({ square: z.number() }) }
      },
      on: {
        square: ({ event }, enq) => {
          enq.spawn(worker, { input: { n: event.n, replyTo: event.replyTo } });
        }
      }
    });
    const actor = createActor(machine).start();

    const results = await Promise.all([
      actor.ask({ type: 'square', n: 3 }),
      actor.ask({ type: 'square', n: 4 })
    ]);

    expect(results).toEqual([{ square: 9 }, { square: 16 }]);
  });

  it('lets a forwarded request be answered by another actor (Akka forward, Proto.Actor Respond)', async () => {
    const backend = createMachine({
      schemas: {
        events: {
          lookup: z.object({
            key: z.string(),
            replyTo: z.custom<ReplyToken<{ value: string }>>()
          })
        }
      },
      on: {
        lookup: ({ event }, enq) => {
          enq.reply(event.replyTo, { value: event.key.toUpperCase() });
        }
      }
    });
    const machine = createMachine({
      schemas: {
        events: { lookup: z.object({ key: z.string() }) },
        replies: { lookup: z.object({ value: z.string() }) }
      },
      invoke: { id: 'backend', src: backend },
      on: {
        lookup: ({ event, children }, enq) => {
          enq.sendTo(children.backend, event);
        }
      }
    });
    const actor = createActor(machine).start();

    expect(await actor.ask({ type: 'lookup', key: 'milk' })).toEqual({
      value: 'MILK'
    });
  });

  it('sends a reply nobody waits for to dead letters (Akka ignoreRef)', () => {
    const deadLetters: any[] = [];
    const actor = createActor(answerMachine, {
      onRejectedEvent: (r) => deadLetters.push(r)
    }).start();

    actor.send({
      type: 'getAnswer',
      question: 'anyone?',
      replyTo: { '@actor': 'nobody', requestId: 'x', requestType: 'getAnswer' }
    });

    expect(deadLetters).toEqual([
      expect.objectContaining({
        reason: 'missingTarget',
        event: expect.objectContaining({
          type: 'xstate.reply',
          value: { answer: 7 }
        })
      })
    ]);
  });

  it('rejects before any state change (Temporal update validator)', async () => {
    const machine = createMachine({
      schemas: {
        context: z.object({ count: z.number() }),
        events: { add: z.object({ n: z.number() }) },
        replies: { add: z.object({ count: z.number() }) },
        rejections: { negative: z.object({}) }
      },
      context: { count: 0 },
      on: {
        add: ({ context, event, reject }, enq) => {
          if (event.n < 0) return reject([{ type: 'negative' }]);
          const count = context.count + event.n;
          enq.reply(event.replyTo, { count });
          return { context: { count } };
        }
      }
    });
    const actor = createActor(machine).start();
    const before = actor.getSnapshot();

    await expect(actor.ask({ type: 'add', n: -1 })).rejects.toBeInstanceOf(
      EventRejectedError
    );
    expect(actor.getSnapshot()).toBe(before);
  });

  it('rejects an event refused at the delivery boundary', async () => {
    const machine = setup({
      validator: standardSchemaValidator(),
      schemas: {
        events: { getAnswer: z.object({ question: z.string() }) },
        replies: { getAnswer: z.object({ answer: z.number() }) }
      }
    }).createMachine({
      on: {
        getAnswer: ({ event }, enq) => enq.reply(event.replyTo, { answer: 1 })
      }
    });
    const actor = createActor(machine, { onRejectedEvent: () => {} }).start();

    const error = await actor
      .ask({ type: 'getAnswer', question: 42 as any })
      .catch((e) => e);

    expect(error).toBeInstanceOf(EventRejectedError);
  });

  it('serves a request handler (backend use case, #483 and #4504)', async () => {
    const cart = createMachine({
      schemas: {
        context: z.object({ items: z.array(z.string()) }),
        events: { addItem: z.object({ item: z.string() }) },
        replies: {
          addItem: z.discriminatedUnion('ok', [
            z.object({ ok: z.literal(true), count: z.number() }),
            z.object({ ok: z.literal(false), reason: z.string() })
          ])
        }
      },
      context: { items: [] },
      on: {
        addItem: ({ context, event }, enq) => {
          if (context.items.includes(event.item)) {
            enq.reply(event.replyTo, { ok: false, reason: 'duplicate' });
            return {};
          }
          const items = [...context.items, event.item];
          enq.reply(event.replyTo, { ok: true, count: items.length });
          return { context: { items } };
        }
      }
    });
    const actor = createActor(cart).start();
    const handle = async (body: { item: string }) => {
      const result = await actor.ask(
        { type: 'addItem', item: body.item },
        { timeout: 5000 }
      );
      return result.ok
        ? { status: 200, body: { count: result.count } }
        : { status: 409, body: { error: result.reason } };
    };

    expect(await handle({ item: 'milk' })).toEqual({
      status: 200,
      body: { count: 1 }
    });
    expect(await handle({ item: 'milk' })).toEqual({
      status: 409,
      body: { error: 'duplicate' }
    });
  });

  it('does not let a restored token answer a new ask (Erlang process aliases)', async () => {
    const actor = createActor(pendingMachine).start();
    actor.ask({ type: 'request', value: 'old' }).catch(() => {});
    const persisted = JSON.parse(JSON.stringify(actor.getPersistedSnapshot()));
    actor.stop();

    const deadLetters: any[] = [];
    const restored = restoreActor(pendingMachine, persisted, {
      onRejectedEvent: (r) => deadLetters.push(r)
    }).start();
    expect(restored.getSnapshot().context.pending).toMatchObject({
      requestType: 'request'
    });

    // The restored token answers nobody: its asker is gone.
    restored.send({ type: 'finish' });
    expect(deadLetters).toEqual([
      expect.objectContaining({ reason: 'missingTarget' })
    ]);
  });
});

describe('enq.ask (Akka context.ask)', () => {
  const priceService = createMachine({
    schemas: {
      events: {
        getPrice: z.object({ sku: z.string() }),
        hang: z.object({})
      },
      replies: {
        getPrice: z.object({ price: z.number() }),
        hang: z.object({})
      },
      context: z.object({
        held: z.custom<ReplyToken<{}>>().optional()
      })
    },
    context: { held: undefined },
    on: {
      getPrice: ({ event }, enq) => {
        enq.reply(event.replyTo, { price: event.sku.length * 10 });
      },
      hang: ({ event }) => ({ context: { held: event.replyTo } })
    }
  });

  const checkoutSetup = setup({
    actors: { priceService },
    schemas: {
      children: {
        prices: z.custom<ActorRefFrom<typeof priceService>>()
      },
      context: z.object({
        price: z.number().optional(),
        error: z.string().optional()
      }),
      events: {
        quote: z.object({ sku: z.string() }),
        wait: z.object({ timeout: z.number() }),
        priced: z.object({ price: z.number() }),
        failed: z.object({ message: z.string() })
      }
    }
  });

  const checkout = checkoutSetup.createMachine({
    context: {},
    invoke: { id: 'prices', src: 'priceService' },
    on: {
      quote: ({ event, children }, enq) => {
        enq.ask(
          children.prices,
          { type: 'getPrice', sku: event.sku },
          {
            reply: (reply) => ({ type: 'priced', price: reply.price }),
            error: (error) => ({ type: 'failed', message: error.name })
          }
        );
      },
      wait: ({ event, children }, enq) => {
        enq.ask(
          children.prices,
          { type: 'hang' },
          {
            reply: () => ({ type: 'priced', price: -1 }),
            error: (error) => ({ type: 'failed', message: error.name }),
            timeout: event.timeout
          }
        );
      },
      priced: ({ event }) => ({ context: { price: event.price } }),
      failed: ({ event }) => ({ context: { error: event.message } })
    }
  });

  it('maps the reply into an event for the asking machine', async () => {
    const actor = createActor(checkout).start();

    actor.send({ type: 'quote', sku: 'milk' });

    await waitFor(actor, (s) => s.context.price !== undefined);
    expect(actor.getSnapshot().context.price).toBe(40);
  });

  it('types the request and reply from the target ref', () => {
    checkoutSetup.createMachine({
      context: {},
      invoke: { id: 'prices', src: 'priceService' },
      on: {
        quote: ({ children }, enq) => {
          enq.ask(
            children.prices,
            // @ts-expect-error unknown request
            { type: 'nope' },
            { reply: () => ({ type: 'priced', price: 0 }) }
          );
          enq.ask(
            children.prices,
            { type: 'getPrice', sku: 'x' },
            {
              reply: (reply) => {
                reply.price satisfies number;
                // @ts-expect-error
                reply.price satisfies string;
                return { type: 'priced', price: reply.price };
              }
            }
          );
        }
      }
    });
  });

  it('maps a timeout through error', async () => {
    const clock = new SimulatedClock();
    const actor = createActor(checkout, { clock }).start();

    actor.send({ type: 'wait', timeout: 100 });
    clock.increment(100);

    await waitFor(actor, (s) => s.context.error !== undefined);
    expect(actor.getSnapshot().context.error).toBe('AskTimeoutError');
  });

  it('maps a rejected request through error', async () => {
    const closed = createMachine({
      schemas: {
        events: { getPrice: z.object({ sku: z.string() }) },
        replies: { getPrice: z.object({ price: z.number() }) }
      },
      initial: 'closed',
      states: {
        closed: {},
        open: {
          on: {
            getPrice: ({ event }, enq) => enq.reply(event.replyTo, { price: 1 })
          }
        }
      }
    });
    const machine = setup({
      actors: { closed },
      schemas: {
        children: { shop: z.custom<ActorRefFrom<typeof closed>>() },
        context: z.object({ error: z.string().optional() }),
        events: {
          quote: z.object({}),
          priced: z.object({ price: z.number() }),
          failed: z.object({ message: z.string() })
        }
      }
    }).createMachine({
      context: {},
      invoke: { id: 'shop', src: 'closed' },
      on: {
        quote: ({ children }, enq) => {
          enq.ask(
            children.shop,
            { type: 'getPrice', sku: 'x' },
            {
              reply: (reply) => ({ type: 'priced', price: reply.price }),
              error: (error) => ({ type: 'failed', message: error.name })
            }
          );
        },
        failed: ({ event }) => ({ context: { error: event.message } })
      }
    });
    const actor = createActor(machine).start();

    actor.send({ type: 'quote' });

    await waitFor(actor, (s) => s.context.error !== undefined);
    expect(actor.getSnapshot().context.error).toBe('EventRejectedError');
  });

  it('aggregates replies from several actors (Akka response aggregator)', async () => {
    const machine = setup({
      actors: { priceService },
      schemas: {
        children: {
          prices: z.custom<ActorRefFrom<typeof priceService>>()
        },
        context: z.object({ prices: z.array(z.number()) }),
        events: {
          quoteAll: z.object({ skus: z.array(z.string()) }),
          priced: z.object({ price: z.number() })
        }
      }
    }).createMachine({
      context: { prices: [] },
      invoke: { id: 'prices', src: 'priceService' },
      on: {
        quoteAll: ({ event, children }, enq) => {
          for (const sku of event.skus) {
            enq.ask(
              children.prices,
              { type: 'getPrice', sku },
              { reply: (reply) => ({ type: 'priced', price: reply.price }) }
            );
          }
        },
        priced: ({ context, event }) => ({
          context: { prices: [...context.prices, event.price] }
        })
      }
    });
    const actor = createActor(machine).start();

    actor.send({ type: 'quoteAll', skus: ['a', 'bb', 'ccc'] });

    await waitFor(actor, (s) => s.context.prices.length === 3);
    expect(actor.getSnapshot().context.prices).toEqual([10, 20, 30]);
  });
});

describe('ask: delivery edge cases', () => {
  it('delivers enq.ask replies from an actor in another system', async () => {
    const service = createMachine({
      schemas: {
        events: { getPrice: z.object({ sku: z.string() }) },
        replies: { getPrice: z.object({ price: z.number() }) }
      },
      on: {
        getPrice: ({ event }, enq) =>
          enq.reply(event.replyTo, { price: event.sku.length })
      }
    });
    const serviceActor = createActor(service).start();
    const checkout = createMachine({
      schemas: {
        input: z.object({
          service: z.custom<ActorRefFrom<typeof service>>()
        }),
        context: z.object({
          service: z.custom<ActorRefFrom<typeof service>>(),
          price: z.number().optional()
        }),
        events: {
          quote: z.object({}),
          priced: z.object({ price: z.number() })
        }
      },
      context: ({ input }) => ({ service: input.service }),
      on: {
        quote: ({ context }, enq) => {
          enq.ask(
            context.service,
            { type: 'getPrice', sku: 'milk' },
            { reply: (reply) => ({ type: 'priced', price: reply.price }) }
          );
        },
        priced: ({ context, event }) => ({
          context: { ...context, price: event.price }
        })
      }
    });
    const actor = createActor(checkout, {
      input: { service: serviceActor }
    }).start();

    actor.send({ type: 'quote' });

    await waitFor(actor, (s) => s.context.price !== undefined);
    expect(actor.getSnapshot().context.price).toBe(4);
  });

  it('does not validate the injected replyTo against strict event schemas', async () => {
    const machine = setup({
      validator: standardSchemaValidator(),
      schemas: {
        events: { ping: z.strictObject({}) },
        replies: { ping: z.object({ pong: z.boolean() }) }
      }
    }).createMachine({
      on: {
        ping: ({ event }, enq) => enq.reply(event.replyTo, { pong: true })
      }
    });
    const actor = createActor(machine).start();

    expect(await actor.ask({ type: 'ping' })).toEqual({ pong: true });
  });

  it('still validates a replyTo key that the event schema declares', async () => {
    const machine = setup({
      validator: standardSchemaValidator(),
      schemas: {
        events: {
          ping: z.strictObject({
            replyTo: z.custom<ReplyToken<{ pong: boolean }>>(
              (value) =>
                typeof value === 'object' &&
                value !== null &&
                'requestId' in value
            )
          })
        },
        replies: { ping: z.object({ pong: z.boolean() }) }
      }
    }).createMachine({
      on: {
        ping: ({ event }, enq) => enq.reply(event.replyTo, { pong: true })
      }
    });
    const actor = createActor(machine).start();

    expect(await actor.ask({ type: 'ping' })).toEqual({ pong: true });
  });

  it('maps a request refused by event validation through enq.ask error', async () => {
    const search = setup({
      validator: standardSchemaValidator(),
      schemas: {
        events: { search: z.object({ query: z.string().min(1) }) },
        replies: { search: z.object({ hits: z.number() }) }
      }
    }).createMachine({
      on: {
        search: ({ event }, enq) => enq.reply(event.replyTo, { hits: 1 })
      }
    });
    const machine = setup({
      actors: { search },
      schemas: {
        children: { search: z.custom<ActorRefFrom<typeof search>>() },
        context: z.object({ error: z.string().optional() }),
        events: {
          go: z.object({}),
          found: z.object({ hits: z.number() }),
          failed: z.object({ message: z.string() })
        }
      }
    }).createMachine({
      context: {},
      invoke: { id: 'search', src: 'search' },
      on: {
        go: ({ children }, enq) => {
          enq.ask(
            children.search,
            { type: 'search', query: '' },
            {
              reply: (reply) => ({ type: 'found', hits: reply.hits }),
              error: (error) => ({ type: 'failed', message: error.name })
            }
          );
        },
        failed: ({ event }) => ({ context: { error: event.message } })
      }
    });
    const actor = createActor(machine).start();

    actor.send({ type: 'go' });

    await waitFor(actor, (s) => s.context.error !== undefined);
    expect(actor.getSnapshot().context.error).toBe('EventRejectedError');
  });

  it('rejects asks pending on an actor stopped before it started', async () => {
    const actor = createActor(answerMachine);

    const promise = actor.ask({ type: 'getAnswer', question: 'x' });
    actor.stop();

    await expect(promise).rejects.toBeInstanceOf(ActorStoppedError);
    await expect(
      actor.ask({ type: 'getAnswer', question: 'y' })
    ).rejects.toBeInstanceOf(ActorStoppedError);
  });

  it("checks a forwarded reply against the asked actor's reply schema", async () => {
    const backend = createMachine({
      schemas: {
        events: {
          count: z.object({
            replyTo: z.custom<ReplyToken<{ count: number }>>()
          })
        }
      },
      on: {
        count: ({ event }, enq) => enq.reply(event.replyTo, { count: -1 })
      }
    });
    const frontend = setup({
      validator: standardSchemaValidator(),
      schemas: {
        events: { count: z.object({}) },
        replies: { count: z.object({ count: z.number().nonnegative() }) }
      }
    }).createMachine({
      invoke: { id: 'backend', src: backend },
      on: {
        count: ({ event, children }, enq) => {
          enq.sendTo(children.backend, event);
        }
      }
    });
    const actor = createActor(frontend).start();

    await expect(actor.ask({ type: 'count' })).rejects.toMatchObject({
      name: 'ActorValidationError',
      boundary: 'reply'
    });
  });

  it('keeps tokens stored under keys named like snapshot internals', async () => {
    const machine = createMachine({
      schemas: {
        context: z.object({
          children: z.object({
            pending: z.custom<ReplyToken<{ ok: boolean }>>().optional()
          }),
          byToken: z.custom<Map<ReplyToken<{ ok: boolean }>, string>>()
        }),
        events: {
          start: z.object({}),
          byKey: z.object({}),
          finish: z.object({})
        },
        replies: {
          start: z.object({ ok: z.boolean() }),
          byKey: z.object({ ok: z.boolean() })
        }
      },
      context: { children: {}, byToken: new Map() },
      on: {
        start: ({ context, event }) => ({
          context: { ...context, children: { pending: event.replyTo } }
        }),
        byKey: ({ context, event }) => ({
          context: {
            ...context,
            byToken: new Map([[event.replyTo!, 'held']])
          }
        }),
        finish: ({ context }, enq) => {
          enq.reply(context.children.pending, { ok: true });
          for (const token of context.byToken.keys()) {
            enq.reply(token, { ok: true });
          }
          return { context: { children: {}, byToken: new Map() } };
        }
      }
    });
    const actor = createActor(machine).start();

    const first = actor.ask({ type: 'start' });
    await Promise.resolve();
    await Promise.resolve();
    const second = actor.ask({ type: 'byKey' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    actor.send({ type: 'finish' });

    expect(await first).toEqual({ ok: true });
    expect(await second).toEqual({ ok: true });
  });

  it('stops the enq.ask helper when the asking actor stops', () => {
    const service = createMachine({
      schemas: {
        events: { hang: z.object({}) },
        replies: { hang: z.object({}) },
        context: z.object({ held: z.custom<ReplyToken<{}>>().optional() })
      },
      context: {},
      on: { hang: ({ event }) => ({ context: { held: event.replyTo } }) }
    });
    const serviceActor = createActor(service).start();
    let helper: any;
    const parent = createMachine({
      schemas: {
        input: z.object({ s: z.custom<ActorRefFrom<typeof service>>() }),
        context: z.object({ s: z.custom<ActorRefFrom<typeof service>>() }),
        events: { go: z.object({}), done: z.object({}) }
      },
      context: ({ input }) => ({ s: input.s }),
      on: {
        go: ({ context }, enq) => {
          helper = enq.ask(
            context.s,
            { type: 'hang' },
            { reply: () => ({ type: 'done' }) }
          );
        }
      }
    });
    const actor = createActor(parent, { input: { s: serviceActor } }).start();
    actor.send({ type: 'go' });
    expect(helper.getSnapshot().status).toBe('active');

    actor.stop();

    expect(helper.getSnapshot().status).not.toBe('active');
    expect((serviceActor.system as any)._askReceivers?.size ?? 0).toBe(0);
  });

  it('maps a target stopped before it started through enq.ask error', async () => {
    const target = createActor(answerMachine);
    const machine = createMachine({
      schemas: {
        context: z.object({ error: z.string().optional() }),
        events: {
          go: z.object({}),
          answered: z.object({}),
          failed: z.object({ message: z.string() })
        }
      },
      context: {},
      on: {
        go: (_, enq) => {
          enq.ask(
            target,
            { type: 'getAnswer', question: 'x' },
            {
              reply: () => ({ type: 'answered' }),
              error: (error) => ({ type: 'failed', message: error.name })
            }
          );
        },
        failed: ({ event }) => ({ context: { error: event.message } })
      }
    });
    const actor = createActor(machine).start();

    actor.send({ type: 'go' });
    target.stop();

    await waitFor(actor, (s) => s.context.error !== undefined);
    expect(actor.getSnapshot().context.error).toBe('ActorStoppedError');
  });

  it('throws on getPersistedSnapshot() while an enq.ask() helper is pending and succeeds after it settles', async () => {
    const responder = createMachine({
      schemas: {
        context: z.object({
          pending: z.custom<ReplyToken<{ price: number }>>().optional()
        }),
        events: {
          getPrice: z.object({ sku: z.string() }),
          resolvePrice: z.object({ price: z.number() })
        },
        replies: {
          getPrice: z.object({ price: z.number() })
        }
      },
      context: { pending: undefined },
      on: {
        getPrice: ({ event }) => ({ context: { pending: event.replyTo } }),
        resolvePrice: ({ context, event }, enq) => {
          if (context.pending) {
            enq.reply(context.pending, { price: event.price });
          }
          return { context: { pending: undefined } };
        }
      }
    });

    const machine = createMachine({
      actors: { responder },
      schemas: {
        context: z.object({ price: z.number().optional() }),
        events: {
          ask: z.object({}),
          gotPrice: z.object({ price: z.number() })
        }
      },
      context: {},
      on: {
        ask: (_, enq) => {
          const service = enq.spawn('responder', { id: 'service' });
          enq.ask(
            service,
            { type: 'getPrice', sku: 'A' },
            {
              reply: (reply) => ({ type: 'gotPrice', price: reply.price })
            }
          );
        },
        gotPrice: ({ event }) => ({ context: { price: event.price } })
      }
    });

    const actor = createActor(machine).start();
    actor.send({ type: 'ask' });
    expect(() => actor.getPersistedSnapshot()).toThrow(/enq\.ask\(\)/);

    (actor.getSnapshot().children.service as any).send({
      type: 'resolvePrice',
      price: 42
    });
    await waitFor(actor, (s) => s.context.price === 42);

    const persisted = JSON.parse(JSON.stringify(actor.getPersistedSnapshot()));
    actor.stop();
    const restored = restoreActor(machine, persisted).start();
    expect(restored.getSnapshot().context.price).toBe(42);
    restored.stop();
  });

  it('rejects a malformed replyTo that the event schema declares', () => {
    const machine = setup({
      validator: standardSchemaValidator(),
      schemas: {
        events: {
          ping: z.object({
            replyTo: z
              .custom<ReplyToken<{ pong: boolean }>>(
                (value) =>
                  typeof value === 'object' &&
                  value !== null &&
                  'requestId' in value
              )
              .optional()
          })
        },
        replies: { ping: z.object({ pong: z.boolean() }) }
      }
    }).createMachine({
      on: {
        ping: ({ event }, enq) => enq.reply(event.replyTo, { pong: true })
      }
    });
    const rejected: unknown[] = [];
    const actor = createActor(machine, {
      onRejectedEvent: (r) => rejected.push(r)
    }).start();

    actor.send({ type: 'ping', replyTo: 'bad' as any });

    expect(actor.getSnapshot().status).toBe('active');
    expect(rejected).toHaveLength(1);
  });

  it('types replyTo from replies declared inline in setup().createMachine', async () => {
    const machine = setup({}).createMachine({
      schemas: {
        events: { count: z.object({}) },
        replies: { count: z.object({ n: z.number() }) }
      },
      on: {
        count: ({ event }, enq) => enq.reply(event.replyTo, { n: 1 })
      }
    });
    const actor = createActor(machine).start();

    const reply = await actor.ask({ type: 'count' });
    reply.n satisfies number;
    expect(reply).toEqual({ n: 1 });
  });

  it('lets setup().extend() replace a reply schema', async () => {
    const machine = setup({
      schemas: {
        events: { count: z.object({}) },
        replies: { count: z.object({ n: z.number() }) }
      }
    })
      .extend({
        schemas: { replies: { count: z.object({ label: z.string() }) } }
      })
      .createMachine({
        on: {
          count: ({ event }, enq) => enq.reply(event.replyTo, { label: 'one' })
        }
      });
    const actor = createActor(machine).start();

    const reply = await actor.ask({ type: 'count' });
    reply.label satisfies string;
    expect(reply).toEqual({ label: 'one' });
  });

  it('rejects transforming reply schemas when validating', () => {
    setup({
      validator: standardSchemaValidator(),
      schemas: {
        events: { count: z.object({}) },
        // @ts-expect-error reply schemas must not transform
        replies: { count: z.string().transform((value) => value.length) }
      }
    });
  });

  const askViaParent = async (target: ActorRefFrom<typeof answerMachine>) => {
    const machine = createMachine({
      schemas: {
        context: z.object({ error: z.instanceof(Error).optional() }),
        events: {
          go: z.object({}),
          answered: z.object({}),
          failed: z.object({ error: z.instanceof(Error) })
        }
      },
      context: {},
      on: {
        go: (_, enq) => {
          enq.ask(
            target,
            { type: 'getAnswer', question: 'x' },
            {
              reply: () => ({ type: 'answered' }),
              error: (error) => ({ type: 'failed', error })
            }
          );
        },
        failed: ({ event }) => ({ context: { error: event.error } })
      }
    });
    const actor = createActor(machine).start();
    actor.send({ type: 'go' });
    const snap = await waitFor(actor, (s) => s.context.error !== undefined);
    return snap.context.error;
  };

  it('maps already-stopped targets (started, unstarted, or stopped in the same transition) to ActorStoppedError without sending in enq.ask', async () => {
    const startedTarget = createActor(answerMachine).start();
    startedTarget.stop();

    const startedError = await askViaParent(startedTarget);
    expect(startedError).toBeInstanceOf(ActorStoppedError);

    const unstartedDeadLetters: unknown[] = [];
    const unstartedTarget = createActor(answerMachine, {
      onRejectedEvent: (r) => unstartedDeadLetters.push(r)
    });
    unstartedTarget.stop();

    const unstartedError = await askViaParent(unstartedTarget);
    expect(unstartedError).toBeInstanceOf(ActorStoppedError);
    expect(unstartedDeadLetters).toEqual([]);

    const sameTransitionCaller = setup({
      actors: { answerMachine },
      schemas: {
        children: {
          target: z.custom<ActorRefFrom<typeof answerMachine>>()
        },
        context: z.object({ error: z.instanceof(Error).optional() }),
        events: {
          go: z.object({}),
          answered: z.object({}),
          failed: z.object({ error: z.instanceof(Error) })
        }
      }
    }).createMachine({
      context: {},
      invoke: { id: 'target', src: 'answerMachine' },
      on: {
        go: ({ children }, enq) => {
          enq.stop(children.target);
          enq.ask(
            children.target,
            { type: 'getAnswer', question: 'y' },
            {
              reply: () => ({ type: 'answered' }),
              error: (error) => ({ type: 'failed', error })
            }
          );
        },
        failed: ({ event }) => ({ context: { error: event.error } })
      }
    });
    const callerActor = createActor(sameTransitionCaller).start();
    callerActor.send({ type: 'go' });
    const snap = await waitFor(
      callerActor,
      (s) => s.context.error !== undefined
    );
    expect(snap.context.error).toBeInstanceOf(ActorStoppedError);
  });

  it('does not relay to already-done or already-errored targets in enq.ask and observes the target error', async () => {
    const boom = new Error('boom');
    const doneAsync = createAsyncLogic({
      run: async () => 'ok'
    });
    const failedAsync = createAsyncLogic({
      run: async () => {
        throw boom;
      }
    });

    const doneDeadLetters: unknown[] = [];
    const doneTarget = createActor(doneAsync, {
      onRejectedEvent: (r) => doneDeadLetters.push(r)
    }).start();
    await waitFor(doneTarget, (s) => s.status === 'done');

    const doneError = await askViaParent(
      doneTarget as unknown as ActorRefFrom<typeof answerMachine>
    );
    expect(doneError).toBeInstanceOf(ActorStoppedError);
    expect(doneDeadLetters).toEqual([]);

    // Do not pre-subscribe to failedTarget's errors: enq.ask must observe the
    // failure so it neither emits a dead letter nor escapes globally.
    const failedDeadLetters: unknown[] = [];
    const failedTarget = createActor(failedAsync, {
      onRejectedEvent: (r) => failedDeadLetters.push(r)
    }).start();
    while (failedTarget.getSnapshot().status === 'active') {
      await Promise.resolve();
    }
    expect(failedTarget.getSnapshot().status).toBe('error');

    const failedError = await askViaParent(
      failedTarget as unknown as ActorRefFrom<typeof answerMachine>
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(failedError).toBeInstanceOf(ActorStoppedError);
    expect(failedError?.cause).toBe(boom);
    expect(failedDeadLetters).toEqual([]);
    expect(reportedUnhandledErrors).toEqual([]);
  });

  it('preserves and observes the actor error when actor.ask is called on an already-errored actor', async () => {
    const boom = new Error('already failed');
    const machine = createMachine({
      schemas: {
        events: {
          ping: z.object({}),
          crash: z.object({})
        },
        replies: { ping: z.object({ ok: z.boolean() }) }
      },
      on: {
        ping: ({ event }, enq) => enq.reply(event.replyTo, { ok: true }),
        crash: () => {
          throw boom;
        }
      }
    });
    const actor = createActor(machine).start();
    actor.send({ type: 'crash' });
    expect(actor.getSnapshot().status).toBe('error');

    const error = await actor.ask({ type: 'ping' }).catch((e) => e);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(error).toBeInstanceOf(ActorStoppedError);
    expect(error.cause).toBe(boom);
    expect(reportedUnhandledErrors).toEqual([]);
  });

  it('observes initialTransition errors when enq.ask or actor.ask runs before start()', async () => {
    const boom = new Error('init boom');
    const failingInit = createMachine({
      schemas: {
        events: { getAnswer: z.object({ question: z.string() }) },
        replies: { getAnswer: z.object({ answer: z.number() }) }
      },
      context: () => {
        throw boom;
      },
      on: {
        getAnswer: ({ event }, enq) => enq.reply(event.replyTo, { answer: 1 })
      }
    });

    const askTarget = createActor(failingInit);
    expect(askTarget.getSnapshot().status).toBe('error');
    const askError = await askTarget
      .ask({ type: 'getAnswer', question: 'x' })
      .catch((e) => e);
    askTarget.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(askError).toBeInstanceOf(ActorStoppedError);
    expect(askError.cause).toBe(boom);
    expect(reportedUnhandledErrors).toEqual([]);

    const enqTarget = createActor(failingInit);
    expect(enqTarget.getSnapshot().status).toBe('error');
    const enqError = await askViaParent(
      enqTarget as unknown as ActorRefFrom<typeof answerMachine>
    );
    enqTarget.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(enqError).toBeInstanceOf(ActorStoppedError);
    expect(enqError?.cause).toBe(boom);
    expect(reportedUnhandledErrors).toEqual([]);
  });

  it('observes initialization errors through a public wrapper before start', async () => {
    const cause = new Error('initialization failed');
    const actor = createActor(
      createMachine({
        context: () => {
          throw cause;
        }
      })
    );
    const wrapper = {
      getSnapshot: () => actor.getSnapshot(),
      subscribe: actor.subscribe.bind(actor),
      send: actor.send.bind(actor)
    };
    const failure = await askViaParent(
      wrapper as unknown as ActorRefFrom<typeof answerMachine>
    );
    expect(failure?.cause).toBe(cause);
    actor.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reportedUnhandledErrors).toEqual([]);
  });

  it('observes a startup error handled through a forwarding proxy', async () => {
    const boom = new Error('init boom');
    const failing = createMachine({
      context: () => {
        throw boom;
      }
    });
    const ref = new Proxy(createActor(failing), {});
    const error = vi.fn();

    ref.start();
    ref.subscribe({ error });

    expect(error).toHaveBeenCalledWith(boom);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reportedUnhandledErrors).toEqual([]);
  });

  it('handles read-only proxies and frozen refs wrapping unsubscribed errored actors in actor.ask and enq.ask', async () => {
    const boom = new Error('proxy boom');
    const failing = createMachine({
      schemas: {
        events: {
          getAnswer: z.object({ question: z.string() }),
          crash: z.object({})
        },
        replies: { getAnswer: z.object({ answer: z.number() }) }
      },
      on: {
        getAnswer: ({ event }, enq) => enq.reply(event.replyTo, { answer: 1 }),
        crash: () => {
          throw boom;
        }
      }
    });
    const failingInit = createMachine({
      schemas: {
        events: { getAnswer: z.object({ question: z.string() }) },
        replies: { getAnswer: z.object({ answer: z.number() }) }
      },
      context: () => {
        throw boom;
      },
      on: {
        getAnswer: ({ event }, enq) => enq.reply(event.replyTo, { answer: 1 })
      }
    });

    const wrapReadOnly = <T extends object>(target: T, bindMethods: boolean) =>
      new Proxy(target, {
        ...(bindMethods && {
          get(t, prop) {
            const value = Reflect.get(t, prop, t);
            return typeof value === 'function' ? value.bind(t) : value;
          }
        }),
        set() {
          return false;
        }
      });

    for (const bindMethods of [false, true]) {
      // Already-started unsubscribed errored actor behind a read-only proxy:
      const startedForAsk = createActor(failing).start();
      startedForAsk.send({ type: 'crash' });
      const askError = await wrapReadOnly(startedForAsk, bindMethods)
        .ask({ type: 'getAnswer', question: 'x' })
        .catch((e) => e);
      expect(askError).toBeInstanceOf(ActorStoppedError);
      expect(askError.cause).toBe(boom);

      const startedForEnq = createActor(failing).start();
      startedForEnq.send({ type: 'crash' });
      const enqError = await askViaParent(
        wrapReadOnly(startedForEnq, bindMethods) as unknown as ActorRefFrom<
          typeof answerMachine
        >
      );
      expect(enqError).toBeInstanceOf(ActorStoppedError);
      expect(enqError?.cause).toBe(boom);

      // Unstarted initialTransition-errored actor behind a read-only proxy, then start():
      const preStartForAsk = createActor(failingInit);
      const preAskError = await wrapReadOnly(preStartForAsk, bindMethods)
        .ask({ type: 'getAnswer', question: 'x' })
        .catch((e) => e);
      preStartForAsk.start();
      expect(preAskError).toBeInstanceOf(ActorStoppedError);
      expect(preAskError.cause).toBe(boom);

      const preStartForEnq = createActor(failingInit);
      const preEnqError = await askViaParent(
        wrapReadOnly(preStartForEnq, bindMethods) as unknown as ActorRefFrom<
          typeof answerMachine
        >
      );
      preStartForEnq.start();
      expect(preEnqError).toBeInstanceOf(ActorStoppedError);
      expect(preEnqError?.cause).toBe(boom);
    }

    // Frozen errored actor ref (no property writes allowed):
    const frozenTarget = createActor(failing).start();
    frozenTarget.send({ type: 'crash' });
    Object.freeze(frozenTarget);
    const frozenError = await frozenTarget
      .ask({ type: 'getAnswer', question: 'x' })
      .catch((e) => e);
    expect(frozenError).toBeInstanceOf(ActorStoppedError);
    expect(frozenError.cause).toBe(boom);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reportedUnhandledErrors).toEqual([]);
  });
});
