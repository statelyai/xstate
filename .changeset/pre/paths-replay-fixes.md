---
'@xstate/test': patch
---

`testPaths()` failure replay fixes:

- A path that diverges from its planned states is no longer saved by `failures`, and its error has no `fixture`. Replaying a fixture does not compare the run with the planned path, so a saved divergence replayed as a pass and was deleted as fixed.
- With `failures: { replay: 'only', key }`, saved failures replay even when path planning fails, for example when traversal exceeds `limit`. Without an explicit `key`, a planning failure still throws, because the default key depends on the planned paths.
