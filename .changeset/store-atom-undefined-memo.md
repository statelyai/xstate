---
'@xstate/store': patch
---

Avoid spurious subscriber notifications when writable or computed atoms remain `undefined` across updates.
