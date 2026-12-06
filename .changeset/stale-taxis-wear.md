---
"xstate": patch
"@xstate/effect": patch
"@xstate/scxml": patch
---

Preserve outputs from completed compound and nested parallel regions when the remaining regions finish later.

Graph traversal explores paths that differ by a completed region's output. Effect snapshot codecs preserve JSON region outputs with existing schemas.

Imported SCXML parallel completion events leave `_event.data` undefined. Compound state completion still carries `<donedata>`.
