---
'@xstate/scxml': patch
---

SCXML `<assign>` now updates array elements and object properties at bracketed locations. For example, `<assign location="scores[1]" expr="5"/>` updates the second score while preserving earlier snapshots.
