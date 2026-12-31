---
'@xstate/store-angular': patch
'@xstate/store-vue': patch
---

Angular and Vue now infer the full store snapshot when you omit the selector. Previously the result was `unknown`.

```ts
injectStore(store)().context.count; // Angular
useSelector(store).value.context.count; // Vue
```
