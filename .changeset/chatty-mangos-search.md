---
'@xstate/store': patch
---

With the default event strategy, `undoRedo` now keeps redo history when `skipEvent` skips an event such as a cursor move.
