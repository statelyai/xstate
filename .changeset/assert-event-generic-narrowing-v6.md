---
'xstate': patch
---

fix(core): narrow events behind a generic type parameter in `assertEvent`

Calling `assertEvent` inside a function whose event parameter is a generic type parameter (for example `function handle<TEvent extends Events>(event: TEvent)`) compiled, but every property access on `event` afterward failed to type-check with a "Property does not exist on type `ExtractEvent<...>`" error. `assertEvent` now narrows generic event parameters the same way it narrows concrete ones, while still rejecting invalid event descriptors at compile time for generic event types.

`assertEvent` also narrows events whose `type` field is a union of literals (for example `{ type: 'a' | 'b'; value: string }`) when asserting one of those literals, for both concrete and generic event parameters. Narrowing of concrete event types, including catch-all event unions, is unchanged.
