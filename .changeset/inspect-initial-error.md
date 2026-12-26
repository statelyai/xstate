---
'@xstate/store': patch
---

If an inspector throws during its initial notification, `store.inspect()` now removes the failed registration before rethrowing the error. An earlier registration of the same observer object stays active.
