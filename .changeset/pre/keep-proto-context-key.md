---
'xstate': patch
---

`machineFromJSON()` now keeps object keys named `__proto__` (for example in `context` or an `@xstate.assign` action) as own keys, instead of dropping them or using their value as the object's prototype.
