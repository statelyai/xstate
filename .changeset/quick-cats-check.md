---
'xstate': patch
---

`snapshot.can(event)` and `snapshot.check(event)` now give transition functions the `self`, `system` and `parent` that belong to the snapshot. Before, reading state from `self.getSnapshot()` could throw, and a transition that depends on `system.get(…)` or `parent` could be reported as not available:

```ts
const machine = createMachine({
  initial: 'open',
  states: {
    open: {
      on: {
        approve: ({ self }) => {
          if (self.getSnapshot().matches('open')) {
            return { target: 'approved' };
          }
        }
      }
    },
    approved: {}
  }
});

createActor(machine).start().getSnapshot().can({ type: 'approve' });
// true (before: "self.getSnapshot(...).matches is not a function")
```
