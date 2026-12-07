---
'xstate': minor
---

Parents can now react when a child actor rejects an event with `reject(...)`.

- An invoke's `onRejection` transition receives an `xstate.rejection.actor` event with the child's `rejections` and the rejected `event`, typed from the child machine when `src` names a registered actor.
- `enq.subscribeTo(child, { rejected })` maps a spawned child's rejections to a parent event.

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
```
