---
'@xstate/scxml': patch
---

`<assign>` locations now support bracket notation, such as `scores[1]` and `user['name']`, and update the datamodel entry instead of creating a new context key.
