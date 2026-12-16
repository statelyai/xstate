---
'xstate': patch
'@xstate/scxml': patch
'@xstate/effect': patch
---

Reduced bundle sizes for XState machines, SCXML imports, and Effect actors. Machine transitions that leave child actors unchanged allocate less memory.
