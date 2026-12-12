---
'xstate': patch
---

Targeting an active parallel region by id without `reenter: true`, from inside the region or from its parallel state, now keeps the region active, as targeting the machine root does. Its descendants restart at its initial state, but its entry actions do not run again and its invoked actors keep running. Before, the region's entry ran again without its exit, and a region with an `invoke` failed with a duplicate child actor id error (E67). Set `reenter: true` to exit and reenter the region.
