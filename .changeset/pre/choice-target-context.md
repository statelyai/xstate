---
'xstate': patch
---

Choice transitions now typecheck the context their target requires. With `setup()` state schemas, returning a target whose state requires context the machine does not have yet is a type error until the choice returns that context, like any other transition:

```ts
route: {
  choice: () => ({ target: 'done', context: { token: 'ok' } })
}
```
