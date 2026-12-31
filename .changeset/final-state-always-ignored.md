---
"xstate": patch
---

Final states ignore `always` and warn in development.

```ts
states: {
  done: { type: 'final', always: { target: 'retry' } },
  retry: {}
}
// Before, entering done could restart the work in retry.
// Now, done completes its region.
```
