---
'xstate': patch
'@xstate/effect': patch
---

Match `{ event }` timer cancellations against scheduled timers using `matchesTimerKey` semantics in `RuntimeSystem.cancel`, `systemTransition`, and `@xstate/effect` (`createEffectActor`), so reordered or partial built-in event keys clear live host timers and interrupt pending Effect sleep fibers.
