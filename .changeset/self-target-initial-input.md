---
'xstate': patch
---

A compound state that targets itself without `reenter: true` now passes `initial.input` to its initial state again. Before, the initial state was entered without input.

```ts
form: {
  initial: { target: 'step', input: { id: 'a1' } },
  on: { RESET: { target: 'form' } },
  states: {
    step: { entry: ({ input }) => console.log(input.id) }
  }
}
```
