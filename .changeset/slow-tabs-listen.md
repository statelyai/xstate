---
'@xstate/store': patch
---

A throttled `persist` write that was still pending when the store rehydrated, for example after another tab saved, no longer overwrites the newer stored data. A change made while asynchronous storage is being read is kept instead of being replaced by the older data.
