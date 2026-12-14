---
'@xstate/test': minor
---

`propertyTest()` now reports steps that send an event the model would not accept as off-model. When the SUT has `read` and `projectModel`, these steps check that its observation does not change, so it ignores the event too. Failure traces mark them `(off-model)`, and `coverage.offModelSteps` counts them.

A new per-event `offModel` option says how the SUT handles such an event:

```ts
await propertyTest(machine, {
  events: {
    STOP: fc.constant({}), // 'ignored' (default): the send succeeds and nothing changes
    CHECKOUT: { generate: fc.constant({}), offModel: 'rejected' }, // the send may throw; nothing may change
    PAY: { generate: fc.constant({}), offModel: 'unsendable' } // never sent off-model (e.g. a disabled button)
  },
  sut
});
```

To set how many generated steps are off-model, pass `offModelRatio` (0 to 1):

```ts
await propertyTest(machine, { offModelRatio: 0.3, maxCommands: 60, events, sut });
```
