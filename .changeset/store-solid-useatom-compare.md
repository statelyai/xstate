---
'@xstate/store-solid': patch
---

`useAtom`'s custom `compare` callback now types its first argument as `S` instead of `S | undefined`.
