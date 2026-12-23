---
'@xstate/store': patch
---

`undoRedo` no longer groups events into one undo step when `getTransactionId` returns `null`. Returning `null` now means the event has no transaction, the same as returning `undefined`, in both the event and snapshot strategies.
