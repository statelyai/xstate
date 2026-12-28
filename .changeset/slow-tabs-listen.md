---
'@xstate/store': patch
---

A throttled `persist` write that was still pending when the store rehydrated, for example after another tab saved, no longer overwrites the newer stored data.
