---
'xstate': patch
---

`machineFromJSON()` now accepts `onDone` on states and `options` on the root. Before, a machine that used them could be serialized with `machineToJSON()` but not revived:

```ts
const machine = createMachine({
  initial: 'work',
  options: { maxIterations: 1000 },
  states: {
    work: {
      initial: 'open',
      states: {
        open: { on: { finish: { target: 'closed' } } },
        closed: { type: 'final' }
      },
      onDone: { target: 'shipped' }
    },
    shipped: {}
  }
});

machineFromJSON(JSON.parse(JSON.stringify(machineToJSON(machine))));
// before: Unknown key "options" at $ (or "onDone" at $.states.work)
```
