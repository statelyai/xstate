---
'@xstate/store': patch
---

`subscribeToBroadcastStorage(...)` now reports a failed storage read to the persist `onError` callback instead of leaving an unhandled promise rejection.
