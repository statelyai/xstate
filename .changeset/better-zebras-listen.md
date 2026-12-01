---
'@xstate/test': patch
---

Add `unknown: 'fail'` to coverage assertions and coverage-based stop conditions. A gated dimension with unknown entries cannot pass.

```ts
assertTestCoverage(coverage, {
  transitions: 1,
  stateNodes: 1,
  unknown: 'fail'
});
```

Use `strictReplay: true` with `fromEvents` to reject unhandled events before the system under test starts. Supply `strictReplay.allowUnhandled` for intentional no-ops.

Supply both `projectModel()` and the system under test's `read()` for observation comparisons, or omit both for assertion-only tests. Playwright sessions release listeners and tracing when reset fails.
