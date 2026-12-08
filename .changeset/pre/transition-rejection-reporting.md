---
'xstate': minor
---

Report transition rejections after an event is sent. The new `onRejection` actor option is called when a transition rejects the event with `reject(...)`, including partially accepted events, with the same typed `{ source, reasons }` groups that `snapshot.check(event)` returns. The `@xstate.transition` inspection event has a new `rejections` field with the same groups (empty when nothing rejected the event).

```ts
const actor = createActor(checkout, {
  onRejection: (event, rejections, snapshot) => {
    for (const { source, reasons } of rejections) {
      console.log(source, reasons.map((reason) => reason.type));
    }
  }
});
```
