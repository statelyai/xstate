---
'xstate': patch
---

Fixed inactive-target error handling for `actor.ask(...)` and `enq.ask(...)`:

- `enq.ask(...)` now immediately reports `ActorStoppedError` without sending to targets that are already stopped (including stopped before starting or stopped earlier in the same transition), finished, or failed, while preserving `error.cause` and late error observation on failed targets.
- `actor.ask(...)` now preserves the actor's failure as `error.cause` (and observes it so it does not also escape globally) when called on an already-failed actor, matching actors that fail while a request is pending.
