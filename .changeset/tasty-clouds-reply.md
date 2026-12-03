---
'xstate': patch
---

The development error for persisting an inline spawned actor now explains how to register its logic in `setup({ actors: { player: playerMachine } })` and spawn it with `spawn('player', { id, input })`.
