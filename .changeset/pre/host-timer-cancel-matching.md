---
'xstate': patch
'@xstate/effect': patch
---

Canceling a timer by event now clears the matching host timer in core and Effect. Previously, a partial event could remove the logical timer but leave the host waiting.

```ts
// Cancel all after timers for this state.
enq.cancel({ event: { type: 'xstate.after', stateId: 'm.waiting' } });
```

An invocation timeout with a different session ID stays scheduled.
