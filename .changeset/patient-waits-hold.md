---
'xstate': patch
---

`waitFor(...)` now waits without a time limit when `timeout` is passed as `undefined`, the same as when it is omitted. Previously, it rejected right away with `Timeout of undefined ms exceeded`.

```ts
await waitFor(actor, (snapshot) => snapshot.matches('ready'), {
  timeout: options.timeout
});
```
