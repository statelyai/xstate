---
'xstate': patch
---

`machineFromJSON` now restores state completion transitions and the machine's iteration limit. Previously, it rejected `onDone` and `options` in JSON that `machineToJSON` produced.

```ts
const machine = createMachine({
  options: { maxIterations: 1000 },
  initial: 'work',
  states: {
    work: {
      initial: 'done',
      states: { done: { type: 'final' } },
      onDone: { target: 'shipped' }
    },
    shipped: {}
  }
});
const json = JSON.parse(JSON.stringify(machineToJSON(machine)));
const restored = machineFromJSON(json);
createActor(restored).start().getSnapshot().value; // 'shipped'
```
