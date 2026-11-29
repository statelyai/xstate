---
"@xstate/test": minor
---

Coverage now reports which branch of a function transition ran. The new `transitionTargets` dimension records each transition with the target state nodes it resolved to, so a function transition that returns different targets gets one id per branch:

```ts
const { coverage } = await testPaths(checkoutMachine, { fromEvents });

coverage.transitionTargets.covered;
// ['["transitionTarget","checkout.review","PLACE_ORDER",0,["checkout.confirmed"]]', ...]

assertTestCoverage(coverage, { transitionTargets: 1 });
```

Static transitions are declared up front with their config targets. Function transition branches appear once a run takes them.

State nodes and transitions that are reachable only through function transitions are no longer reported as `unknown` after a run visits them. A visited state node, the state nodes reachable from it through config targets, and the transitions out of them are reported as `uncovered` until a run covers them.

Static reachability now treats the ancestors of a nested transition target as active, so their transitions are no longer reported as `unreachable` or `unknown`. State nodes that a `start` snapshot activates, and state nodes a run passes through within one step, also count as visited for reachability.
