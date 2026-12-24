---
'@xstate/codemod': patch
---

`xstate-codemod migrate` now lists a manual migration step, and exits with `2`, for `getInitialSnapshot`, `getNextSnapshot`, other removed or renamed `'xstate'` exports, and the `systemId` option (now `registryKey`) in `createActor`, `invoke` and spawn calls.
