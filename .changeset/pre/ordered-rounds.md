---
"@xstate/test": minor
---

`propertyTest()` accepts `roundOrder: 'sent'` for concurrency rounds. By default any order of a round's events may explain what the SUT did; with `'sent'`, only the order the events were sent in does. Use it for a SUT that acts on each call when it is made, such as an in-process object, to catch one that drops or reorders calls made in the same tick.

```ts
await propertyTest(cacheMachine, {
  concurrency: 3,
  roundOrder: "sent",
  events,
  sut,
});
```
