---
'xstate': patch
'@xstate/solid': patch
---

`fromActorRef` and `useActor` in `@xstate/solid` now update reactive snapshots when an actor fails without intercepting unhandled actor errors, and `xstate` preserves parent `onError` delegation when a child actor only has passive observers.
