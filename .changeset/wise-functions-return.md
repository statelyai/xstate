---
'xstate': patch
---

`machineFromJSON()` now accepts transition objects with a `to` function. Before, `machineToJSON()` could serialize them, but reviving the definition threw an error:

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

machineFromJSON(json, { evaluators: { ts: evaluate } });
// before: Unknown key "to" at $.states.editing.on.submit
```

Evaluators now also receive `value`, `output`, `parent` and `system` in `scope`, so a revived transition function can read the same arguments as the original:

```ts
const invoke = {
  src: 'loadUser',
  onDone: {
    to: ({ output }) => ({ target: 'ready', context: { name: output.name } })
  }
};
```
