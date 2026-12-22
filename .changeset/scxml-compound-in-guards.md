---
'@xstate/scxml': patch
---

Transition conditions that combine `In(...)` with other expressions are now evaluated correctly. Previously, a condition that started with `In(...)` or `!In(...)` ignored everything after the predicate or read it as part of the state ID, and `In(...)` elsewhere in a condition could miss a state that was entered earlier in the same step.

```xml
<transition event="GO" cond="In('ready') &amp;&amp; count > 5" target="next" />
```
