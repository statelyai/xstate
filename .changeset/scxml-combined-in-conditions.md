---
'@xstate/scxml': patch
---

Fixed imported SCXML conditions that combine several `In(...)` calls, or that check a state entered earlier in the same step.

```xml
<parallel id="checkout">
  <transition cond="In('paid') &amp;&amp; In('reserved')" target="shipping"/>
  <!-- ... -->
</parallel>
```
