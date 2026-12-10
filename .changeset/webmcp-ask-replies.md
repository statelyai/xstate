---
'@xstate/webmcp': minor
---

Event tools for events declared in a machine's `schemas.replies` now use `actor.ask(...)` and return the machine's reply. The tool call's `signal` cancels the wait. Other event tools are unchanged.
