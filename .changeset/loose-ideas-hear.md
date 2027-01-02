---
"xstate": patch
---

TypeScript now checks for runtime events in callbacks such as `entry`, `exit` and `always`. For example, a machine that accepts only `PING` can still enter a state when an invoked actor completes.

```ts
// Before, TypeScript allowed this even when the event had no n.
entry: ({ event }) => console.log(event.n);

// Now, check the event type before reading n.
entry: ({ event }) => {
  if (event.type === 'PING') {
    console.log(event.n);
  }
};
```

A handler for `PING` still knows the type of `event.n`. The events accepted by `actor.send` and `actor.trigger` stay the same.
