---
"xstate": patch
"@xstate/effect": patch
---

Preserve outputs from completed compound and nested parallel regions when the remaining regions finish later.

Graph traversal explores paths that differ by a completed region's output. Effect snapshot codecs preserve JSON region outputs with existing schemas.
