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

Use `assertTestCoverage(coverage, { sutComparisons: 1 })` to require at least one observation comparison. Playwright sessions release listeners and tracing when reset fails.
