---
'@xstate/store': patch
---

Fix selectors and computed atoms returning old data after their getter throws. They now throw until the getter works again. Subscribers get updates again after that.
