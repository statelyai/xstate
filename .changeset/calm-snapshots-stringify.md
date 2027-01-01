---
'xstate': patch
---

Snapshots with recorded history now serialize state IDs. Previously, `JSON.stringify` could throw a circular reference error.

```ts
const json = JSON.stringify(actor.getSnapshot());
const snapshot = machine.resolveState(JSON.parse(json));
// A transition to a history state resumes the recorded state.
```
