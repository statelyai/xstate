---
'@xstate/test': patch
---

`@xstate/test` is now [`@statelyai/test`](https://github.com/statelyai/test), published from its own repository. It tests any app against a model (a React app, a web page through Playwright, an HTTP API, a CLI), not only apps built with XState. The API and every entry point are unchanged:

```diff
- import { propertyTest, testPaths } from '@xstate/test';
- import { createPlaywrightSut } from '@xstate/test/playwright';
+ import { propertyTest, testPaths } from '@statelyai/test';
+ import { createPlaywrightSut } from '@statelyai/test/playwright';
```

`@xstate/test` is deprecated. It re-exports `@statelyai/test` from each entry point (`/paths`, `/schema`, `/effect-schema`, `/vitest`, `/playwright`) so existing imports keep working, and it will be removed in the next major version. Saved failures stay in `.xstate-test/`.
