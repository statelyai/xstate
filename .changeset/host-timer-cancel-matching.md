---
'xstate': patch
'@xstate/effect': patch
---

Cancelling a timer with a partial, reordered, or full `{ event }` key now clears the scheduled host timer across live actors, `systemTransition`, durable hosts, and `@xstate/effect` while respecting invocation `sessionId` scoping.

```ts
// Cancels all pending `after` timers on `m.waiting`, including host timers and Effect sleep fibers
enq.cancel({ event: { type: 'xstate.after', stateId: 'm.waiting' } });
```
