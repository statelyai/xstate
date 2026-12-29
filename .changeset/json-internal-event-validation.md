---
'xstate': patch
---

`eventSchema(machine)` now rejects internal events after a JSON round trip, including events that match wildcard patterns such as `change.*`.
