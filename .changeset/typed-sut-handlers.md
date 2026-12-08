---
'@xstate/test': minor
---

Define a typed handler for each model event with `createSut(logic, config)`. Return an `events` map alongside hooks such as `read` and `settle` from `create()`. Each handler gets its event's payload and the step context.

```ts
const sut = createSut(counterMachine, {
  create: () => {
    const counter = createCounter();
    return {
      events: {
        ADD: ({ amount }) => counter.add(amount),
        RESET: () => counter.reset()
      },
      read: () => counter.value
    };
  },
  projectModel: (snapshot) => snapshot.context.count
});
```
