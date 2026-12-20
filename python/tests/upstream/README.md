# Upstream conformance tests

The reference is [XState 6.0.0-beta.12](https://github.com/statelyai/xstate/tree/d5fd5cc4bbc0774454b154c5bf0100c071c224e3/packages/core/test).
Run the [development checks](../../CONTRIBUTING.md#compare-with-xstate) from the repository root.

## Core

Each JSON file contains the machine and transition table from the matching
`packages/core/test/*.test.ts` file. The two tables from example 6.17 use
separate files. Each row stores the source state string, the resolved start
value, comma-separated event names and the expected result. Python restores
the complete start value because its checkpoint API requires all active regions.
An upstream `undefined` expectation means the state value stays unchanged.
Example 6.16 uses the serialized state membership guard for its callback.

With `XSTATE_JS` set, `check.cjs` checks all 110 rows against the published
JavaScript runtime, including its resolution of partial start values.
`test_upstream.py` also covers the history sequence from example 6.8, ID and
path resolution, and the four cases from `parallelConformance.test.ts`.
This covers part of the core suite. It excludes TypeScript type checks.

## SCXML

The [upstream SCXML runner](https://github.com/statelyai/xstate/blob/d5fd5cc4bbc0774454b154c5bf0100c071c224e3/packages/xstate-scxml/test/scxml.test.ts)
uses `@scion-scxml/test-framework@2.0.16`. The fetch script checks the SHA-512
digest from XState's lockfile. CI discovers 316 XML and JSON pairs.
All 127 supplemental and 189 W3C fixtures run. The JavaScript suite skips
`w3c-ecma/test201.txml`. Python runs this optional Basic HTTP case with one
form-encoded POST to an ephemeral loopback server.

The test adapter translates each document to a Python machine. It uses
transient states for deep initial targets, history defaults with actions,
and transitions that need an extra exit or entry step. The resulting machines
can take more internal steps than the original documents. The tests check
observable results at event boundaries.

Python actors select transitions, process internal events, schedule timers
and run child actors. Each fixture session uses a separate QuickJS context
for the original ECMAScript expressions, scripts and variables. Only the
SCXML suite requires QuickJS. The package has no SCXML import API.

The Python regression for `targetless-transition/test3` in
`tests/test_engine.py` also checks parallel assignment order without QuickJS.

The runner compares active leaves with the supplemental JSON traces.
The two `more-parallel/test10` cases use the upstream runner's alternate
expectations. For `assign-current-small-step/test0`, Python runs the original
SCION script. JavaScript substitutes an equivalent assignment.

W3C machines must complete in `pass`. Three manual cases end in `final`.
Their assertions compare forwarded event fields (230), child exit order
during cancellation (250), and late-bound values and errors (307).
The simulated clock advances through the delays specified by the fixtures.
