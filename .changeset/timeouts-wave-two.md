---
'xstate': patch
---

Stopping an invoked actor or handling its failure now cancels its timeout, even if the invoking state stays active. Reusing the child ID no longer transfers that timeout to a replacement. Older snapshots may still contain the original timeout. If a replacement has the same ID and source as the original child, XState may restore that timeout for the replacement.
