---
'xstate': patch
---

`assertEvent(event, 'greet')` now narrows generic event parameters, including members whose `type` is a union of literals. When a pattern might match multiple template-literal event types, check the payload before reading a property specific to one member.
