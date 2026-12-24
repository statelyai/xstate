---
'xstate': patch
---

`getPersistedSnapshot()` now throws error `E81` when an actor owns an active `enq.listen()`, `enq.subscribeTo()`, or `enq.ask()` helper instead of silently dropping it and losing mapped events after `restoreActor()`. Stop the helper with `enq.stop(ref)` before persisting (or wait for `enq.ask()` to settle), use `invoke` with `onDone`/`onError`/`onSnapshot`, or use pure system transitions with `systemLogic.mappers`.
