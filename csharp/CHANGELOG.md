# Changelog

## 0.1.0-beta.3 (2026-12-21)

This release includes the [XState v6 beta.12 changes from statelyai/xstate-csharp#11](https://github.com/statelyai/xstate-csharp/pull/11). The following changes apply when upgrading from beta.1.

### Breaking changes

* Recompile callers of `StateBuilder.Invoke` and the `ChildRecord`, `ChildToRestore` and `SpawnEffect` constructors. The new rejection parameters are optional in source but change the compiled signatures. Add a trailing discard (`_`) when deconstructing these records if you do not use `RelayRejections`.
* Parallel states select transitions per active leaf in document order. A transition across regions reenters the parallel state, so sibling regions restart and their entry actions run again.
* Targeting the root from a descendant keeps the root active unless you request reentry. Following a history default no longer reruns the parent's initial transition.
* Invoked actors receive input after entry actions run. Input expressions now see context updates from those actions.
* Named delays take precedence over duration literals. Replace invalid durations such as `s` or `.s` with a number and unit, such as `1s`.

### Features and fixes

* Use `Reject` to refuse a transition, `Check` to inspect the outcome and `onRejection` to handle a child's rejection. Hosts that run rejecting machines must handle `EmitEvent`.
* Experimental `Invariant` and `Ensures` checks throw `ContractViolationError` on failure.
* Delays accept compound durations such as `1h10m10s`. Restored timers keep their saved deadlines even when the host clock is behind.

## 0.1.0-beta.2 (2026-12-20)

The [beta.2 release](https://github.com/statelyai/xstate/pull/6070) included the same [C# changes](https://github.com/statelyai/xstate-csharp/pull/11). NuGet publication did not complete.

## [0.1.0-beta.1](https://github.com/statelyai/xstate-csharp/compare/v0.1.0-alpha.1...v0.1.0-beta.1) (2026-11-20)


### Miscellaneous Chores

* release beta prereleases ([#9](https://github.com/statelyai/xstate-csharp/issues/9)) ([1537e6c](https://github.com/statelyai/xstate-csharp/commit/1537e6c5172d80598450ebe5f063663bda214a00))

## [0.1.0-alpha.1](https://github.com/statelyai/xstate-csharp/compare/v0.1.0-alpha...v0.1.0-alpha.1) (2026-11-20)


### ⚠ BREAKING CHANGES

* persisted snapshot JSON field names changed, and MaxMicrosteps no longer defaults to a bound.

### Features

* sync with xstate v6 beta.3 ([#5](https://github.com/statelyai/xstate-csharp/issues/5)) ([76f5f6f](https://github.com/statelyai/xstate-csharp/commit/76f5f6f4e54dfa8515106de39361ce892e2123ec))
