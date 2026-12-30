---
'xstate': patch
---

Stopping an invoked actor or handling its failure now cancels its timeout, even if the invoking state stays active. Reusing the child ID no longer transfers that timeout to a replacement.
