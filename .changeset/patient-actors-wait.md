---
'xstate': patch
---

`waitFor` now waits for the full timeout even when it exceeds the native timer limit of about 24.8 days.

```ts
await waitFor(actor, (snapshot) => snapshot.matches('approved'), {
  timeout: 30 * 24 * 60 * 60 * 1000
});
// Before, the timeout could fire immediately.
// Now the actor has 30 days to reach approved.
```
