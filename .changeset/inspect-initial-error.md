---
'@xstate/store': patch
---

If the first notification throws, `store.inspect` removes the failed registration. Earlier and nested registrations that succeeded stay active.

```ts
try {
  store.inspect(() => {
    throw new Error('Inspector failed');
  });
} catch (error) {
  console.error(error);
}
store.trigger.inc(); // Previously, this called the failed inspector again.
```
