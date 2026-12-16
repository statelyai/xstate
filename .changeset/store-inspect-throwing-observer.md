---
'@xstate/store': patch
---

Fixed `store.inspect()` keeping an inspector which throws while receiving its initial event. The caller never got a subscription to unsubscribe, so every later `send()` reported that same failure.
