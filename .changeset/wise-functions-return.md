---
'xstate': patch
---

`machineFromJSON()` now restores transitions with a `to` function. Previously, it rejected the `to` field that `machineToJSON()` wrote.

```ts
const machine = createMachine({
  initial: 'editing',
  states: {
    editing: {
      on: {
        submit: {
          description: 'Submit the form',
          to: () => ({ target: 'submitted' })
        }
      }
    },
    submitted: {}
  }
});

const json = JSON.parse(JSON.stringify(machineToJSON(machine)));

// Before, this threw 'Unknown key "to" at $.states.editing.on.submit'.
// Now, sending submit to the restored machine takes it to submitted.
const restored = machineFromJSON(json, { evaluators: { ts: evaluate } });
```

Evaluators for transition functions can read `value`, `output`, `parent` and `system` from `scope`.
