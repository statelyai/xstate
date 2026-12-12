import {
  createActor,
  createAsyncLogic,
  createMachine,
  waitFor,
  type ReplyToken
} from 'xstate';
import { z } from 'zod';
import { createMockModelContext, createWebMCP } from '../src/index.ts';

const placeOrder = createAsyncLogic({
  run: async ({ input }: { input: { items: string[] } }) => {
    if (input.items.includes('broken')) {
      throw new Error('Payment failed');
    }
    return `order-${input.items.length}`;
  }
});

const checkoutMachine = createMachine({
  schemas: {
    events: {
      'cart.add': z
        .object({ sku: z.string() })
        .describe('Add an item to the cart.'),
      'cart.clear': z.object({}),
      'checkout.start': z.object({}).describe('Start checkout.'),
      'checkout.confirm': z.object({}).describe('Place the order.'),
      cancel: z.object({}).describe('Cancel checkout.')
    }
  },
  context: { items: [] as string[], orderId: null as string | null },
  initial: 'shopping',
  states: {
    shopping: {
      on: {
        'cart.add': ({ context, event }) => ({
          context: { ...context, items: [...context.items, event.sku] }
        }),
        'cart.clear': {
          description: 'Remove every item from the cart.',
          to: ({ context }) => ({ context: { ...context, items: [] } })
        },
        'checkout.start': ({ context }) =>
          context.items.length > 0 ? { target: 'checkout' } : undefined
      }
    },
    checkout: {
      on: {
        'checkout.confirm': { target: 'placing' },
        cancel: { target: 'shopping' }
      }
    },
    placing: {
      invoke: {
        src: placeOrder,
        input: ({ context }) => ({ items: context.items }),
        onDone: ({ context, event }) => ({
          target: 'confirmed',
          context: { ...context, orderId: event.output }
        })
      }
    },
    confirmed: { type: 'final' }
  }
});

const names = (tools: readonly { name: string }[]) =>
  tools.map((tool) => tool.name).sort();

describe('machine tools', () => {
  it('uses transition descriptions when the schema has none', () => {
    const actor = createActor(checkoutMachine).start();
    const webMCP = createWebMCP(actor, { events: 'cart.clear' });

    expect(webMCP.tools[0]).toMatchObject({
      name: 'cart_clear',
      description: 'Remove every item from the cart.'
    });
  });

  it('only offers tools the current state handles', () => {
    const actor = createActor(checkoutMachine).start();
    const webMCP = createWebMCP(actor, { events: '*' });

    expect(names(webMCP.tools)).toEqual([
      'cancel',
      'cart_add',
      'cart_clear',
      'checkout_confirm',
      'checkout_start',
      'get_state'
    ]);
    expect(names(webMCP.getAvailableTools())).toEqual([
      'cart_add',
      'cart_clear',
      'checkout_start',
      'get_state'
    ]);

    actor.send({ type: 'cart.add', sku: 'apple' });
    actor.send({ type: 'checkout.start' });

    expect(names(webMCP.getAvailableTools())).toEqual([
      'cancel',
      'checkout_confirm',
      'get_state'
    ]);
  });

  it('registers and unregisters tools as the state changes', async () => {
    const actor = createActor(checkoutMachine).start();
    const modelContext = createMockModelContext();
    const registration = createWebMCP(actor, { events: '*' }).register({
      modelContext
    });

    await registration.ready;
    expect(modelContext.getToolNames().sort()).toEqual([
      'cart_add',
      'cart_clear',
      'checkout_start',
      'get_state'
    ]);

    await expect(
      modelContext.executeTool('cart_add', { sku: 'apple' })
    ).resolves.toEqual({ status: 'active', state: 'shopping' });
    await modelContext.executeTool('checkout_start');
    await Promise.resolve();

    expect(modelContext.getToolNames().sort()).toEqual([
      'cancel',
      'checkout_confirm',
      'get_state'
    ]);

    registration.unregister();
    actor.send({ type: 'cancel' });
    await Promise.resolve();

    expect(modelContext.getToolNames()).toEqual([]);
  });

  it('unregisters event tools when the machine finishes', async () => {
    const actor = createActor(checkoutMachine).start();
    const modelContext = createMockModelContext();

    await createWebMCP(actor, { events: '*' }).register({ modelContext }).ready;

    actor.send({ type: 'cart.add', sku: 'apple' });
    actor.send({ type: 'checkout.start' });
    actor.send({ type: 'checkout.confirm' });
    await vi.waitFor(() => expect(actor.getSnapshot().status).toBe('done'));

    expect(modelContext.getToolNames()).toEqual(['get_state']);
    await expect(modelContext.executeTool('get_state')).resolves.toEqual({
      status: 'done',
      state: 'confirmed'
    });
  });

  it('rejects an event the state cannot take, including guarded ones', async () => {
    const actor = createActor(checkoutMachine).start();
    const webMCP = createWebMCP(actor, {
      events: '*',
      availability: 'always'
    });
    const byName = (name: string) =>
      webMCP.tools.find((tool) => tool.name === name)!;

    expect(webMCP.getAvailableTools()).toHaveLength(webMCP.tools.length);
    await expect(byName('checkout_start').execute({})).rejects.toThrow(
      'Tool "checkout_start" cannot run in the current state. Available tools: cart_add, cart_clear, checkout_start, get_state.'
    );
    await expect(byName('cancel').execute({})).rejects.toThrow(
      /Tool "cancel" cannot run in the current state/
    );
    expect(actor.getSnapshot().value).toBe('shopping');
  });

  it('runs a custom tool that sends several events and waits', async () => {
    const actor = createActor(checkoutMachine).start();
    const modelContext = createMockModelContext();
    const webMCP = createWebMCP(actor, {
      events: [],
      tools: ({ tool }) => ({
        quickCheckout: tool({
          description: 'Buy the given items.',
          input: z.object({ skus: z.array(z.string()).min(1) }),
          annotations: { consequentialHint: true },
          async execute({ skus }, { send, waitFor }) {
            for (const sku of skus) {
              send({ type: 'cart.add', sku });
            }
            send({ type: 'checkout.start' });
            send({ type: 'checkout.confirm' });
            const snapshot = await waitFor((s) => s.matches('confirmed'));
            return { orderId: snapshot.context.orderId };
          }
        })
      })
    });

    await webMCP.register({ modelContext }).ready;

    await expect(
      modelContext.executeTool('quickCheckout', { skus: ['a', 'b'] })
    ).resolves.toEqual({ orderId: 'order-2' });
  });

  it('rejects waitFor when the machine errors', async () => {
    const actor = createActor(checkoutMachine);
    actor.subscribe({ error: () => {} });
    actor.start();
    const webMCP = createWebMCP(actor, {
      events: [],
      stateTool: false,
      tools: ({ tool }) => ({
        buyBroken: tool({
          description: 'Buy a broken item.',
          async execute(_input, { send, waitFor }) {
            send({ type: 'cart.add', sku: 'broken' });
            send({ type: 'checkout.start' });
            send({ type: 'checkout.confirm' });
            return waitFor((s) => s.matches('confirmed'));
          }
        })
      })
    });

    await expect(webMCP.tools[0].execute({})).rejects.toThrow('Payment failed');
  });

  it('unregisters event tools and settles waitFor when the actor stops', async () => {
    const actor = createActor(checkoutMachine).start();
    const modelContext = createMockModelContext();
    let waiting!: () => void;
    const waitStarted = new Promise<void>((resolve) => (waiting = resolve));
    const webMCP = createWebMCP(actor, {
      events: '*',
      tools: ({ tool }) => ({
        awaitOrder: tool({
          description: 'Wait for the order.',
          execute: (_input, { waitFor }) =>
            waitFor((s) => {
              waiting();
              return s.matches('confirmed');
            })
        })
      })
    });
    await webMCP.register({ modelContext }).ready;

    const call = modelContext.executeTool('awaitOrder');
    // Stop only once the wait is pending, so completion has to settle it.
    await waitStarted;
    actor.stop();

    await expect(call).rejects.toThrow(/stopped/);
    expect(modelContext.getToolNames().sort()).toEqual([
      'awaitOrder',
      'get_state'
    ]);
  });

  it('skips registrations that a state change superseded', async () => {
    const actor = createActor(checkoutMachine).start();
    const modelContext = createMockModelContext();
    const registration = createWebMCP(actor, { events: '*' }).register({
      modelContext
    });
    actor.send({ type: 'cart.add', sku: 'a' });
    actor.send({ type: 'checkout.start' });

    await expect(registration.ready).resolves.toBeUndefined();
    await Promise.resolve();
    expect(modelContext.getToolNames().sort()).toEqual([
      'cancel',
      'checkout_confirm',
      'get_state'
    ]);
  });

  it('uses the most specific wildcard transition description', () => {
    const machine = createMachine({
      schemas: {
        events: {
          'pointer.move': z.object({ x: z.number() }),
          'pointer.up': z.object({})
        }
      },
      on: {
        '*': { description: 'Handle any event.', to: () => ({}) },
        'pointer.*': { description: 'Track the pointer.', to: () => ({}) },
        'pointer.up': { description: 'Release the pointer.', to: () => ({}) }
      }
    });
    const webMCP = createWebMCP(createActor(machine).start(), {
      events: 'pointer.*',
      stateTool: false
    });

    expect(
      webMCP.tools.map(({ name, description }) => ({ name, description }))
    ).toEqual([
      { name: 'pointer_move', description: 'Track the pointer.' },
      { name: 'pointer_up', description: 'Release the pointer.' }
    ]);
  });
});

describe('event tools with reply schemas', () => {
  const ALL = ['milk', 'eggs', 'milk tea'];
  const search = createAsyncLogic({
    run: async ({ input }: { input: { keyword: string } }) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return ALL.filter((note) => note.includes(input.keyword));
    }
  });

  // The machine decides when a search is done, so the tool returns results
  // for the requested keyword rather than whatever state it lands in first.
  const notesMachine = createMachine({
    schemas: {
      context: z.object({
        keyword: z.string(),
        notes: z.array(z.string()),
        pending: z.custom<ReplyToken<{ notes: string[] }>>().optional()
      }),
      events: {
        search: z
          .object({ keyword: z.string() })
          .describe('Search notes by keyword.')
      },
      replies: {
        search: z.object({ notes: z.array(z.string()) })
      }
    },
    context: { keyword: '', notes: [], pending: undefined },
    initial: 'idle',
    states: {
      idle: {
        on: {
          search: ({ context, event }) => ({
            target: 'loading',
            context: {
              ...context,
              keyword: event.keyword,
              pending: event.replyTo
            }
          })
        }
      },
      loading: {
        invoke: {
          src: search,
          input: ({ context }) => ({ keyword: context.keyword }),
          onDone: ({ context, event }, enq) => {
            const notes = event.output as string[];
            if (context.pending) enq.reply(context.pending, { notes });
            return {
              target: 'idle',
              context: { ...context, notes, pending: undefined }
            };
          }
        }
      }
    }
  });

  it('waits for the machine reply and returns it', async () => {
    const actor = createActor(notesMachine).start();
    const webMCP = createWebMCP(actor, { events: 'search' });

    const result = await webMCP.tools[0].execute({ keyword: 'milk' });

    expect(result).toEqual({ notes: ['milk', 'milk tea'] });
    expect(actor.getSnapshot().value).toBe('idle');
  });

  it('keeps the state check for askable events', async () => {
    const actor = createActor(notesMachine).start();
    const webMCP = createWebMCP(actor, { events: 'search' });

    const first = webMCP.tools[0].execute({ keyword: 'milk' });
    await expect(webMCP.tools[0].execute({ keyword: 'eggs' })).rejects.toThrow(
      'cannot run in the current state'
    );
    await first;
  });

  it('cancels the wait when the tool call is aborted after the ask starts', async () => {
    const actor = createActor(notesMachine).start();
    const webMCP = createWebMCP(actor, { events: 'search' });
    const controller = new AbortController();

    const result = webMCP.tools[0].execute(
      { keyword: 'milk' },
      { signal: controller.signal }
    );
    await waitFor(actor, (s) => s.matches('loading'));
    controller.abort(new Error('cancelled while loading'));

    await expect(result).rejects.toThrow('cancelled while loading');
  });

  it('lets the machine require replyTo for askable events', async () => {
    const reportMachine = createMachine({
      schemas: {
        events: { report: z.object({}).describe('Generate a report.') },
        replies: { report: z.object({ ok: z.boolean() }) }
      },
      on: {
        // Plain `send` (no replyTo) is not handled.
        report: ({ event }, enq) => {
          if (!event.replyTo) return;
          enq.reply(event.replyTo, { ok: true });
          return {};
        }
      }
    });
    const actor = createActor(reportMachine).start();
    const webMCP = createWebMCP(actor, { events: 'report' });

    expect(await webMCP.tools[0].execute({})).toEqual({ ok: true });
  });

  it('rejects when the tool call is aborted', async () => {
    const actor = createActor(notesMachine).start();
    const webMCP = createWebMCP(actor, { events: 'search' });
    const controller = new AbortController();

    const result = webMCP.tools[0].execute(
      { keyword: 'milk' },
      { signal: controller.signal }
    );
    controller.abort(new Error('cancelled by agent'));

    await expect(result).rejects.toThrow('cancelled by agent');
  });
});
