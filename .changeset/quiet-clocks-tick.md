---
'xstate': patch
---

`createActor(...)` now uses the default `clock` and `logger` when these options are passed as `undefined`. Previously, the actor failed as soon as it scheduled a delay or logged, for example when a component passes an optional `clock` prop through.

```ts
const actor = createActor(machine, { clock: props.clock });
```
