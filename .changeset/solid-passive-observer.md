---
'@xstate/solid': patch
---

`fromActorRef` and `useActor` now update reactive snapshots when an actor fails without intercepting unhandled actor errors.
