---
'@xstate/test': patch
---

`testPaths()` from `@xstate/test/paths` now accepts `failures: true` and `failures: { dir, replay, key }`, the same as `testPaths()` from `@xstate/test`. Before, those values threw `failureStore.load is not a function`.

```ts
import { testPaths } from '@xstate/test/paths';

await testPaths(machine, { events, sut, failures: true });
```
