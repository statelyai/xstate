---
'xstate': patch
---

A parallel state whose regions are atomic final states now completes only after every region has been entered, so region entry actions and outputs are reflected in the done event.
