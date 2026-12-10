import { z } from 'zod';
import {
  ActorStoppedError,
  AskTimeoutError,
  EventRejectedError,
  ReplyToken,
  SimulatedClock,
  createActor,
  createCallbackLogic,
  createMachine,
  setup
} from '../src';
import { standardSchemaValidator } from '../src/validation/index.ts';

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
