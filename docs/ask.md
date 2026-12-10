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

- arrives in transitions with `event.replyTo`, a reply token;
- is accepted by `actor.ask(...)`, which resolves with the reply type;
- must include `replyTo` when sent with `actor.send(...)`.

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

A machine that stores one pending request should answer the old one before it overwrites it. Otherwise the earlier caller waits until its timeout.

## Domain failures are replies

Model expected failures in the reply schema, for example with a discriminated union. The caller gets a typed result instead of an `unknown` rejection reason.

```ts
replies: {
  withdraw: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), balance: z.number() }),
    z.object({ ok: z.literal(false), reason: z.string() }),
  ]);
}
```

## When `ask` rejects

`actor.ask(...)` rejects only when the request itself fails:

| Error                | When                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `EventRejectedError` | The actor would not accept the event in its current state. Nothing is sent. `error.rejections` holds the `reject(...)` reasons, if any. See [rejections](rejections.md). |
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

## Validating replies

With a [validator](typescript.md#runtime-validation), each `enq.reply(...)` value is checked against its reply schema. An invalid reply fails the actor with an `ActorValidationError` whose `boundary` is `'reply'`.

## How replies are delivered

`enq.reply(token, value)` sends an `xstate.reply` event to the address in the token, like `enq.sendTo(...)` with a [serialized actor ref](persistence.md#serialized-actor-refs). Inspection sees it as a send.
