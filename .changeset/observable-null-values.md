---
'xstate': patch
---

Observable actors now update their `context` when the observable emits `null`. Previously, the actor kept the last non-null value.

```ts
const actor = createActor(createObservableLogic(() => of('user', null)));
actor.start();

actor.getSnapshot().context; // null (previously 'user')
```

The same applies to `createStepLogic(...)` when `run` returns `{ context: null }`.
