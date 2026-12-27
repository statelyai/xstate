# `@xstate/test` (deprecated)

`@xstate/test` has been renamed to
[`@statelyai/test`](https://github.com/statelyai/test#readme). It tests any app against a
model, not only apps built with XState.

This package re-exports `@statelyai/test` so existing imports keep working. It
receives no new features and will be removed in the next major version.

## Migrate

These steps are for `@xstate/test` 2.0 beta. From 0.x or 1.0 beta, first follow
[Migrating from `@xstate/test`](https://github.com/statelyai/test#migrating-from-xstatetest).

```bash
pnpm remove @xstate/test
pnpm add -D @statelyai/test@beta
```

Then replace `@xstate/test` with `@statelyai/test` in your imports. Every entry
point keeps its path:

| `@xstate/test` | `@statelyai/test` |
| --- | --- |
| `@xstate/test` | `@statelyai/test` |
| `@xstate/test/paths` | `@statelyai/test/paths` |
| `@xstate/test/schema` | `@statelyai/test/schema` |
| `@xstate/test/effect-schema` | `@statelyai/test/effect-schema` |
| `@xstate/test/vitest` | `@statelyai/test/vitest` |
| `@xstate/test/playwright` | `@statelyai/test/playwright` |

Saved failures stay in `.xstate-test/` and replay as before.
