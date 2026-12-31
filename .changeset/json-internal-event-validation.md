---
'xstate': patch
---

After a JSON round trip, `eventSchema` now rejects internal events, including names that match an internal wildcard. Previously, public validation could accept them.

```ts
// The machine declares change.* as internal.
const saved = JSON.stringify(machineToJSON(machine));
const restored = machineFromJSON(JSON.parse(saved));
const result = await eventSchema(restored)['~standard'].validate({
  type: 'change.value'
});
// result.issues reports the internal event.
```
