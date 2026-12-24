---
'xstate': patch
---

`waitFor()` now waits for the full `timeout` when it is longer than 2,147,483,647 milliseconds (about 24.8 days). Before, it rejected almost immediately:

```ts
await waitFor(actor, (snapshot) => snapshot.matches('approved'), {
  timeout: 30 * 24 * 60 * 60 * 1000 // 30 days
});
```
