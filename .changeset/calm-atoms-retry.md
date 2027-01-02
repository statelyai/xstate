---
'@xstate/store': patch
---

Fix selectors and computed atoms returning old data after their getter throws. They now throw until the getter works again. Subscribers are called when it works again even if the value is the same as before the error.
