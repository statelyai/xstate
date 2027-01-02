---
'xstate': patch
---

TypeScript no longer suggests `SimulatedClock.start()`. That method never existed at runtime. Use `increment` to advance the clock.

```ts
const clock = new SimulatedClock();
// Before, TypeScript accepted clock.start(1), which threw at runtime.
clock.increment(1000); // Advance one second.
```
