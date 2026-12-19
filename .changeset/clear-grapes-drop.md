---
"@xstate/webmcp": patch
---

The `get_state` tool now rejects already-aborted calls before reading state. Errors thrown by `output` reject the tool promise.
