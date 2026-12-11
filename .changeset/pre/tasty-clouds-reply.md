---
'xstate': patch
---

The development error for persisting an inline spawned actor now explains how to register its logic in `createMachine({ actors: { player: playerMachine } })` and spawn it through that registered source.
