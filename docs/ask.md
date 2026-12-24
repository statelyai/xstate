---
title: Ask and reply
description: Send a request to an actor and wait for its typed reply with actor.ask(...).
---

`actor.ask(event)` sends an event and returns a promise for the actor's reply. The machine declares which events can be asked and what each one replies with. It answers with `enq.reply(...)`, right away or from a later transition.

```ts
import { createActor, createMachine } from "xstate";
import { z } from "zod";

const counterMachine = createMachine({
  schemas: {
    context: z.object({ count: z.number() }),
    events: {
      increment: z.object({ by: z.number() }),
    },
    replies: {
      increment: z.object({ count: z.number() }),
    },
  },
  context: { count: 0 },
  on: {
    increment: ({ context, event }, enq) => {
      const count = context.count + event.by;
      enq.reply(event.replyTo, { count });
      return { context: { count } };
    },
  },
});

const actor = createActor(counterMachine).start();

const { count } = await actor.ask({ type: "increment", by: 2 });
// count: number
```

The promise resolves after the transition is applied, so `actor.getSnapshot()` already shows the new state.

## Declaring askable events

`schemas.replies` maps an event type to the schema of its reply. An event listed there:

- arrives in transitions with `event.replyTo`, a reply token, or `undefined` when it was sent without one;
- is accepted by `actor.ask(...)`, which resolves with the reply type;
- can still be sent with `actor.send(...)` as fire-and-forget, without `replyTo`.

`enq.reply(undefined, value)` does nothing, so the same transition serves both `ask` and plain `send`. Make any schema that stores the token optional, such as `z.custom<ReplyToken<...>>().optional()`.

`actor.ask(...)` only accepts events that have a reply schema. `schemas.replies` works the same way in `setup({ schemas })`.

## Answering later

`event.replyTo` is plain, serializable data: the asker's address and a request id. Store it in `context` and answer from a later transition, for example when an invoked actor finishes.

```ts
import { createActor, setup, type ReplyToken } from "xstate";
import { z } from "zod";

const s = setup({
  schemas: {
    context: z.object({
      query: z.string(),
      results: z.array(z.string()),
      pending: z.custom<ReplyToken<{ count: number }>>().optional(),
    }),
    events: {
      search: z.object({ query: z.string() }),
    },
    replies: {
      search: z.object({ count: z.number() }),
    },
  },
});

const searchMachine = s.createMachine({
  context: { query: "", results: [], pending: undefined },
  initial: "idle",
  states: {
    idle: {
      on: {
        search: ({ context, event }) => ({
          target: "loading",
          context: { ...context, query: event.query, pending: event.replyTo },
        }),
      },
    },
    loading: {
      invoke: s.createInvoke({
        schemas: {
          input: z.object({ query: z.string() }),
          output: z.array(z.string()),
        },
        input: ({ context }) => ({ query: context.query }),
        src: async ({ input, signal }) => {
          const response = await fetch(`/api/search?q=${input.query}`, {
            signal,
          });
          return (await response.json()) as string[];
        },
        onDone: ({ context, event }, enq) => {
          if (context.pending) {
            enq.reply(context.pending, { count: event.output.length });
          }
          return {
            target: "idle",
            context: { ...context, results: event.output, pending: undefined },
          };
        },
      }),
    },
  },
});

const actor = createActor(searchMachine).start();
const { count } = await actor.ask({ type: "search", query: "milk" });
```

The token can also travel in [state input](state-input.md), in another actor's context, or in an event forwarded to another actor, which then answers with `enq.reply(...)` itself.

## Dropped requests

After the actor processes a request, `ask` checks that some live actor in the system still holds the token: in a snapshot (such as `context` or state input) or in a queued event. A request that was neither answered nor kept rejects with `RequestDroppedError`. Overwriting a stored token with a newer one drops the older request, so its caller fails right away instead of waiting for a timeout.

Drop detection only scans running actors in the asking actor's system. Pass `detectDrop: false` when the token is kept anywhere else, such as a closure, another process, another actor system, or an actor that hasn't started yet.

## Domain failures are replies

Model expected failures in the reply schema, for example with a discriminated union. The caller gets a typed result instead of an `unknown` rejection reason.

```ts
replies: {
  withdraw: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), balance: z.number() }),
    z.object({ ok: z.literal(false), reason: z.string() }),
  ]),
}
```

## When `ask` rejects

`actor.ask(...)` rejects only when the request itself fails:

| Error                | When                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `EventRejectedError` | The actor would not accept the event in its current state, so nothing is sent; `error.rejections` holds the `reject(...)` reasons, if any (see [rejections](rejections.md)). Also thrown when the event is refused at delivery, for example by event validation; then `error.cause` holds the validation error. Either way, no transition runs. |
| `ActorStoppedError`  | The actor stops, finishes or fails before it replies. A failure is passed as `error.cause`.                                                                              |
| `AskTimeoutError`    | No reply within `timeout` milliseconds.                                                                                                                                  |
| the signal's reason  | `signal` aborts.                                                                                                                                                         |

```ts
await actor.ask(
  { type: "search", query: "milk" },
  { timeout: 5000, signal: controller.signal },
);
```

A reply that arrives after the caller stopped waiting becomes a dead letter with reason `'missingTarget'`, which `onRejectedEvent` reports.

## Asking from a machine

`enq.ask(ref, event, { reply, error, timeout })` asks another actor from a transition. It maps the reply, or a failure, into an event for the asking machine, so transitions stay pure. The request and reply types come from the target's `schemas.replies`.

```ts
on: {
  quote: ({ event, children }, enq) => {
    enq.ask(
      children.prices,
      { type: 'getPrice', sku: event.sku },
      {
        reply: (reply) => ({ type: 'priced', price: reply.price }),
        error: (error) => ({ type: 'quoteFailed', reason: error.name }),
        timeout: 5000
      }
    );
  },
  priced: ({ event }) => ({ context: { price: event.price } })
}
```

`enq.ask` spawns a short-lived helper actor that owns the reply address. It returns that actor, so `enq.stop(...)` stops waiting. `error` receives the same errors as `actor.ask`, except `RequestDroppedError`. Several `enq.ask` calls can run at once, for example to collect replies from several actors. Calling `getPersistedSnapshot()` while an `enq.ask()` helper is pending throws error `E81`; wait for it to settle or stop the returned actor with `enq.stop(...)` first.

## Validating replies

With a [validator](typescript.md#runtime-validation), each `enq.reply(...)` value is checked against its reply schema. An invalid reply fails the actor with an `ActorValidationError` whose `boundary` is `'reply'`.

## How replies are delivered

`enq.reply(token, value)` sends an `xstate.reply` event to the address in the token, like `enq.sendTo(...)` with a [serialized actor ref](persistence.md#serialized-actor-refs). Inspection sees it as a send.
