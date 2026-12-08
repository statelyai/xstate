---
'xstate': minor
---

Rejections are now emitted events, and parents can react when a child actor rejects an event with `reject(...)`.

- A machine emits the built-in `xstate.rejection` event (`{ event, rejections }`) each time it refuses an event. Observe it with `actor.on('xstate.rejection', ...)`, or map a child's rejections to a parent event with `enq.listen(child, 'xstate.rejection', mapper)`. `'*'` listeners do not receive it.
- Pure `transition(...)` now returns the rejection as an emit effect (`{ kind: 'emit', type: 'xstate.rejection' }`), and `systemTransition(...)` delivers it to listeners and invoke `onRejection` like live actors do.
- An invoke's `onRejection` transition receives an `xstate.rejection.actor` event with the child's `rejections` and the rejected `event`, typed from the child machine when `src` names a registered actor.

```ts
invoke: {
  src: 'checkoutForm',
  id: 'form',
  onRejection: ({ context, event }) => ({
    context: {
      ...context,
      errors: event.rejections.flatMap((group) => group.reasons)
    }
  })
}

actor.on('xstate.rejection', ({ event, rejections }) => {
  console.log(`${event.type} was refused`, rejections);
});
```
