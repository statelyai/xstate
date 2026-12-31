---
'@xstate/effect': patch
---

`setupEffect().extend()` now merges `replies` and `rejections` schemas instead of replacing base entries. `setupEffect` also rejects transforming Effect schemas in `schemas.replies` when runtime validation is enabled.
