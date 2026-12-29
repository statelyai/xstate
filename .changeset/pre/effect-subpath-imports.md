---
'@xstate/effect': patch
---

Import Effect modules by subpath (`effect/Effect`, `effect/Cause`, …) instead of the root `effect` barrel, so the adapter loads only the modules it uses in builds that don't tree-shake, such as dev servers and native dev bundles.
