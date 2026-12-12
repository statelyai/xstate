---
"xstate": minor
---

Add `actor.ask(event)` for request and response. Declare a reply schema per event in `schemas.replies`. The event arrives with a `replyTo` token, which the machine answers with `enq.reply(...)`, right away or from a later transition after storing the token in `context`. Askable events can still be sent with plain `send(...)`; then `replyTo` is `undefined` and `enq.reply(...)` does nothing.

```ts
const machine = createMachine({
  schemas: {
    events: { getTotal: z.object({ currency: z.string() }) },
    replies: { getTotal: z.object({ total: z.number() }) },
  },
  on: {
    getTotal: ({ event }, enq) => {
      enq.reply(event.replyTo, { total: 42 });
    },
  },
});

const { total } = await createActor(machine).start().ask({
  type: "getTotal",
  currency: "USD",
});
```

`actor.ask(...)` rejects with `EventRejectedError` when the actor would not accept the event, `ActorStoppedError` when it stops, finishes or fails first, `RequestDroppedError` when the actor processed the request but no actor holds its token anymore, `AskTimeoutError` after `timeout`, or the signal's reason on abort. With a validator, replies are checked against their schema.

Machines can ask other actors with `enq.ask(ref, event, { reply, error, timeout })`. It maps the reply into an event for the asking machine.

With a validator, a reply is also checked against the reply schema of the actor that was asked, so a reply from an actor the request was forwarded to is held to the same contract. The injected `replyTo` is not checked against strict event schemas. `enq.ask` works with actors from another actor system.
