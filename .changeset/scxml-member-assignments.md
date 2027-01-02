---
'@xstate/scxml': patch
---

SCXML `<assign>` now updates array elements and object properties at bracketed locations. Previously, the importer treated `scores[1]` as a separate data name.

```xml
<assign location="scores[1]" expr="5"/>
<assign location="user['score']" expr="scores[1]"/>
```

If `scores` starts as `[0, 0]` and `user` is an empty object, these assignments set `scores` to `[0, 5]` and `user.score` to `5`. Earlier snapshots keep their original values.
