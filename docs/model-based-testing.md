---
title: Model-based testing
description: Test any app with a model. Generate event sequences from a machine and check any implementation against it with @statelyai/test.
---

A machine describes what a feature should do. Model-based testing uses that machine to generate the tests: `@statelyai/test` produces event sequences from the machine, sends each sequence to the machine and to your implementation, and fails when the two disagree.

The implementation doesn't need to use XState. It can be a React component, a web page driven by Playwright, an HTTP API, a CLI, or a plain class. Only the model is a machine, and `@statelyai/test` drives the implementation through a small adapter you write.

`@statelyai/test` lives in its own repository, [statelyai/test](https://github.com/statelyai/test), and was previously published as `@xstate/test`. The old package re-exports `@statelyai/test` until the next major version; replace `@xstate/test` with `@statelyai/test` in your imports to migrate.

This page tests a hand-written shopping cart against a cart machine. For every option, see the [`@statelyai/test` docs](https://stately.ai/docs/packages/test).

For a specification written with TypeScript functions, see
[standalone models](https://stately.ai/docs/packages/test/standalone-models).
To exercise every enabled event case from each reachable state in a machine, see
[exact event cases](https://stately.ai/docs/packages/test/events#exact-event-cases-for-a-machine).

## Install

```bash
pnpm add -D @statelyai/test@beta fast-check
```

`@statelyai/test` generates values with [fast-check](https://fast-check.dev), which is a required peer dependency.

## Write the model

The model is an ordinary machine. It says what the cart must do: `ADD` adds one of a SKU, `REMOVE` takes a SKU out, and `CHECKOUT` finishes a cart that is not empty.

```ts
import { createMachine, types } from 'xstate';

export const cartMachine = createMachine({
  id: 'cart',
  schemas: {
    context: types<{ items: Record<string, number> }>(),
    events: {
      ADD: types<{ sku: string }>(),
      REMOVE: types<{ sku: string }>(),
      CHECKOUT: types<{}>()
    }
  },
  context: { items: {} },
  initial: 'shopping',
  states: {
    shopping: {
      on: {
        ADD: ({ context, event }) => ({
          context: {
            items: {
              ...context.items,
              [event.sku]: (context.items[event.sku] ?? 0) + 1
            }
          }
        }),
        REMOVE: ({ context, event }) => {
          const { [event.sku]: _removed, ...items } = context.items;
          return { context: { items } };
        },
        CHECKOUT: ({ context }) =>
          Object.keys(context.items).length
            ? { target: 'checkedOut' }
            : undefined
      }
    },
    checkedOut: { type: 'final' }
  }
});
```

The implementation under test is separate code:

```ts
export function createCart() {
  const items: Record<string, number> = {};
  return {
    add: (sku: string) => {
      items[sku] = (items[sku] ?? 0) + 1;
    },
    remove: (sku: string) => {
      delete items[sku];
    },
    items: () => ({ ...items })
  };
}
```

## Describe the events and the system under test

`events` says how to generate each event's payload. The key is the event type, and the value is a fast-check arbitrary for the rest of the event.

`createSut()` connects the implementation. `create()` makes a fresh cart for every run and returns an `events` map with one handler per model event type. Each handler receives that event's payload. `read()` returns what to compare, and `projectModel` selects the matching part of the machine's snapshot.

```ts
import * as fc from 'fast-check';
import { createSut } from '@statelyai/test';

const sku = fc.constantFrom('apple', 'pear');
const events = {
  ADD: fc.record({ sku }),
  REMOVE: fc.record({ sku }),
  CHECKOUT: fc.constant({})
};

const cartSut = createSut(cartMachine, {
  create: () => {
    const cart = createCart();
    return {
      events: {
        ADD: ({ sku }) => cart.add(sku),
        REMOVE: ({ sku }) => cart.remove(sku),
        CHECKOUT: () => {} // Checkout leaves the cart's items unchanged.
      },
      read: () => cart.items()
    };
  },
  projectModel: (snapshot) => snapshot.context.items
});
```

## Generate random sequences

`propertyTest()` generates random sequences of events. For every step, it applies the event to the machine, sends it to the cart, and compares `read()` with `projectModel(snapshot)`.

```ts
import { formatTestCoverage, propertyTest } from '@statelyai/test';

test('the cart matches the model', async () => {
  const { coverage } = await propertyTest(cartMachine, {
    seed: 1,
    numRuns: 100,
    events,
    sut: cartSut
  });
  console.log(formatTestCoverage(coverage));
});
```

The coverage report starts with one line per dimension:

```
states: 2/2 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
stateNodes: 3/3 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
configurations: 2/2 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
statuses: 2/2 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
eventTypes: 4/4 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
transitions: 3/3 covered (100.0%), 0 uncovered, 0 unreachable, 0 unknown
```

All three transitions were taken. `seed` makes the run repeatable.

Generated events are not limited to the ones the current state accepts. When the machine has no transition for an event, the model stays put, the event still goes to the cart, and the step checks that the cart doesn't change either. This catches a SUT that reacts to input the spec rules out. Mark an event `offModel: 'rejected'` when the SUT refuses it with an error, or `offModel: 'unsendable'` when the SUT can't receive it at that point, such as a disabled button. See [Events](https://stately.ai/docs/packages/test/events).

## Walk every path

`testPaths()` takes the same `events` and `sut`, and walks the machine's state graph instead of generating random sequences. Each arbitrary is sampled into three payloads before traversal.

```ts
import { testPaths } from '@statelyai/test';

test('every simple path matches the model', async () => {
  const { results } = await testPaths(cartMachine, {
    pathGenerator: 'simple',
    events,
    sut: cartSut,
    stopWhen: (snapshot) =>
      Object.values(snapshot.context.items).some((qty) => qty >= 2)
  });
  expect(results).toHaveLength(15);
});
```

- `pathGenerator: 'simple'` walks every simple path. The default, `'shortest'`, keeps only the shortest path to each state, and removing the only item leads back to a state that is already reachable, so it never takes `REMOVE`.
- `stopWhen` stops expanding a state once a quantity reaches 2. Quantities grow without bound, so the graph needs a bound.

Use `testPaths()` when the reachable graph is finite and you want every path through it. Use `propertyTest()` when payloads, ordering, or timing matter.

### Find machine contract violations

Edge traversal automatically collects violations of the machine's
[`invariants`](./configuration.md#machine-invariants) and transition
`ensures`. Select it with `pathGenerator: 'edges'`, `cases`, or
`checkUnhandled`. The default path generator is `'shortest'`.

The planner ends each failing branch and keeps exploring from valid snapshots.
If it finds violations, `testPaths()` throws `TestContractViolationError` before
starting the system under test. Each entry in `error.violations` contains the
named `ContractViolationError` and the traversal `events`, including the
attempted event. Initialization failures have an empty trace. For a raised
event, the contract error identifies that event while the trace shows the
events sent by the planner. Each attempted step reports its first violation.
Coverage depends on the event cases, state identity, and traversal limits.
If traversal reaches its limit after finding violations, the report also includes
the limit diagnostic.

### Cover named scenarios

Pass `cover.requirements` to plan walks that collectively cover named steps or
consecutive step sequences. For example, approval and cancellation might each
end a request. The planner uses separate walks for those outcomes and opens a
fresh SUT session for each. It prefers fewer sessions, then fewer total events.
Set `cover.maxPaths` if your test environment has a fixed session budget. If
planning fails, the SUT does not start, unless `failures: { replay: 'only', key }`
replays saved failures. See the [coverage planning
options](https://stately.ai/docs/packages/test/reference#testpaths-options).

For deterministic tests without fast-check, import `testPaths()` and
`replayTest()` from `@statelyai/test/paths`. The same entry point accepts
precomputed paths. Supply event payloads as functions such as
`ADD: () => ({ sku: 'apple' })`. See
[Run tests without fast-check](https://stately.ai/docs/packages/test/quick-start#run-tests-without-fast-check).

### Generate paths without running them

`xstate/graph` generates paths and does not run them. `getShortestPaths(logic, options)`, `getSimplePaths(logic, options)`, and `getPathsFromEvents(logic, events, options)` return `{ state, steps, weight }` objects. Pass any of them to `testPaths()` to run them against the implementation. Paths that contain synthetic events need a `@statelyai/test` version later than 2.0.0-beta.9:

```ts
import { getShortestPaths } from 'xstate/graph';

const paths = getShortestPaths(cartMachine, {
  events: {
    ADD: [{ sku: 'apple' }, { sku: 'pear' }],
    REMOVE: [{ sku: 'apple' }, { sku: 'pear' }]
  },
  stopWhen: (snapshot) =>
    Object.values(snapshot.context.items).some((qty) => qty >= 2)
});

await testPaths(cartMachine, { paths, sut: cartSut });
```

`ADD` can be sent any number of times, so `stopWhen` bounds the traversal the same way it does for `testPaths()`.

For `getShortestPaths()`, `getSimplePaths()`, and `getAdjacencyMap()`, provide cases for every known event type with required payload fields. A keyed `events` map takes nonempty arrays of payloads, without `type`. Events without required payload fields retain their default samples. Map mode also retains invoke completions, errors, and delayed events.

Unconfigured wildcard descriptors retain their default samples alongside concrete event cases. Use an event array to restrict traversal to supplied concrete events.

A case generator receives the current snapshot and runs only where its event type matches an active transition. It must return at least one payload:

```ts
import { getShortestPaths } from 'xstate/graph';

const paths = getShortestPaths(cartMachine, {
  events: {
    ADD: [{ sku: 'apple' }],
    REMOVE: (snapshot) => [
      { sku: Object.keys(snapshot.context.items)[0] ?? 'apple' }
    ]
  },
  stopWhen: (snapshot) => Object.values(snapshot.context.items).some((quantity) => quantity >= 2)
});
```

An event array or a callback returning events still replaces all defaults. Its element types must include every event type that requires a payload. Include synthetic events explicitly when using this mode, for example with `getAllOwnEvents(snapshot)`. A broadly annotated array can declare event variants it never returns; TypeScript cannot prove its runtime contents.

The returned steps are typed with the machine's own events plus the synthetic events in your list, so you can narrow on `event.type` when you replay a path. Each path starts with an `xstate.init` step, which has no event to replay:

```ts
import { createActor, createAsyncLogic, createMachine, types } from 'xstate';
import { getShortestPaths } from 'xstate/graph';

const createCheckout = (charge: () => Promise<string>) =>
  createMachine({
    id: 'checkout',
    schemas: { events: { SUBMIT: types<{ total: number }>() } },
    initial: 'cart',
    states: {
      cart: { on: { SUBMIT: { target: 'paying' } } },
      paying: {
        invoke: {
          id: 'payment',
          src: createAsyncLogic({ run: charge }),
          onDone: { target: 'paid' }
        }
      },
      paid: {}
    }
  });

const paths = getShortestPaths(
  createCheckout(async () => 'receipt'),
  {
    events: [
      { type: 'SUBMIT', total: 10 },
      { type: 'xstate.done.actor', actorId: 'payment', output: 'receipt' }
    ]
  }
);

for (const path of paths) {
  // Let the test decide when the payment finishes.
  let finishPayment = (_receipt: string) => {};
  const payment = new Promise<string>((resolve) => {
    finishPayment = resolve;
  });
  const actor = createActor(createCheckout(() => payment)).start();

  for (const { event, state } of path.steps.slice(1)) {
    if (event.type === 'xstate.done.actor') {
      console.log(`finishing ${event.actorId}`);
      finishPayment(String(event.output));
      await new Promise((resolve) => setTimeout(resolve));
    } else {
      actor.send(event);
    }
    expect(actor.getSnapshot().value).toEqual(state.value);
  }
  actor.stop();
}
```

With an `events` map or the default events, steps are typed with the machine's own events only, although they can also contain synthetic events at runtime. Pass a list or a callback to get the synthetic types.

`getPathsFromEvents()` replays the supplied typed sequence, including synthetic events, and does not require cases for unrelated events.

Let discovery functions infer their type arguments when supplying event lists. Custom callbacks annotated as `PathGenerator` use the same required-case checks.

Traversal covers the supplied samples, not every possible payload. TypeScript event types are erased at runtime; JavaScript callers must supply payload cases explicitly. Traversal does not infer required fields from erased types or validate payloads against schemas. Empty case arrays throw when their event type is applicable. Transition exceptions abort path discovery with the failing state, event, and original error as `cause`.

The default traversal key includes state value, nonempty root context, state inputs, remembered history, and outputs from completed parallel regions. A custom `serializeState` deliberately identifies snapshots as the same exploration state; preserve every distinction that can change the behavior being checked. Single-machine traversal does not explore child actor execution or timer interleavings.

Static directed graphs omit function transitions whose targets require execution and report them through `analysis.diagnostics`; `analysis.transitionTargetsComplete` is false. Microstep inspection records their resolved targets instead.

Graph traversal executes transition functions. If one throws, `getAdjacencyMap()`, `getShortestPaths()`, `getSimplePaths()` and `getPathsFromEvents()` throw an error that identifies the serialized source state and event. The original thrown value is available as `error.cause`. Payload-dependent transitions need representative events through the `events` option. A transition that returns `undefined` for a sample is refused; the returned paths only describe states reachable with the supplied samples.

XState v6 removes the v5 `createTestModel` and `TestModel` exports from `xstate/graph`. Use `testPaths()` from `@statelyai/test/paths` in place of `path.test()`.

The experimental [`createTestModel()` in `@statelyai/test/paths`](https://stately.ai/docs/packages/test/standalone-models) runs and replays standalone specifications written with TypeScript functions.

To inspect the explored edges, pass the result of `getAdjacencyMap` to `adjacencyMapToArray` from `xstate/graph`. Each row contains `state`, `event`, and `nextState`. To concatenate two existing paths, `joinPaths(head, tail)` requires the first step of `tail` to start at the same snapshot object as `head.state`. It removes the duplicated step and adds the weights.

## Read a failure

Change `remove` so that it sets the quantity of a SKU in the cart to zero instead of deleting it:

```ts
remove: (sku: string) => {
  if (sku in items) {
    items[sku] = 0;
  }
},
```

`propertyTest()` now throws a `ModelTestFailureError`. fast-check shrinks the failing sequence to the shortest one it finds, and the message shows each step:

```
Property observation diverged
Reproduce: seed 1, path "1:2:1:2:3", replayPath "N:B"
Fixture: failure.fixture (replayTest)
Shrunk 4 time(s)

start {"value":"shopping","context":{"items":{}}}
1. generator ADD {"sku":"pear"} -> {"value":"shopping","context":{"items":{"pear":1}}}
2. generator REMOVE {"sku":"pear"} -> {"value":"shopping","context":{"items":{}}}
   sut diverged
     model:    {}
     observed: {"pear":0}
```

The first line is `failure.summary`. `Reproduce` lists the fast-check `seed`, `path`, and `replayPath` that rerun the same counterexample, and `Shrunk` counts the shrinking steps fast-check took to reach it. Each numbered line is a step: where the event came from (`generator` for a generated event), the event, and the model's `{ value, context }` after it. Step 2 is the divergence: after `REMOVE pear`, the machine's projection is `{}` and the cart's is `{"pear":0}`.

## Replay a failure

`failure.fixture` is a JSON record of the failing sequence. Commit it, and replay it with `replayTest()` without generating anything:

```ts
import { replayTest, type TestFixture } from '@statelyai/test';
import fixture from './cart-remove.fixture.json';

test('regression: removing an item', async () => {
  await replayTest(cartMachine, fixture as TestFixture, {
    sut: cartSut,
    expect: 'pass'
  });
});
```

With `expect: 'pass'`, the replay must complete without a failure. The default, `expect: 'failure'`, expects the recorded failure to happen again, and throws `ReplayNotReproducedError` when it does not.

If the SUT's `send()` throws or rejects, the trace includes the completed steps and marks the attempted event. The fixture replays the completed steps and retries that event.

To save failures without writing any code, pass `failures: true`. A failing campaign writes its fixture to `.xstate-test/`, and the next campaign replays the saved fixtures before it generates anything. A fixture that no longer fails is deleted.

## Follow an observed outcome

A test can let the system under test choose between legal outcomes. Define
each outcome as an ordinary model event. Configure inputs in `events` and
return the next outcome from the SUT session’s `receive({ signal })` hook.
The runner applies the observed event to the model before selecting another
input. For example, `HEADS` after `FLIP` can enable `CLAIM_PRIZE`.

A saved fixture expects the same output at that step. A different legal
output stops replay with `ReplayNotReproducedError`. An illegal output fails
the conformance check with `ModelTestFailureError`. See
[Follow outcomes from the system under test](https://stately.ai/docs/packages/test/services-and-timers#follow-outcomes-from-the-system-under-test).

## Gate CI on coverage

`assertTestCoverage()` throws when a dimension's covered ratio is below a threshold. The error message contains the full report.

```ts
import { assertTestCoverage } from '@statelyai/test';

const { coverage } = await propertyTest(cartMachine, { events, sut: cartSut });
assertTestCoverage(coverage, { transitions: 1, stateNodes: 1 });
```

A function transition has one id in `transitions`, whichever target it returns. The `transitionTargets` dimension records each transition with the target state nodes it resolved to, so each target a function transition returned gets its own id. Function transition targets are added only when a run takes them, so a `transitionTargets: 1` threshold cannot detect a target that no run reached. To require a specific branch, check `coverage.transitionTargets.covered` for its id. See [Coverage](https://stately.ai/docs/packages/test/concepts#coverage).

For a projection-based test, add `sutComparisons: 1` to the coverage assertion to require at least one app comparison.

To stop when the required coverage is reached, use the same policy for
`until` and the post-run assertion. The assertion also checks runs that
stop after reaching their budget.

```ts
const requiredCoverage = { transitions: 1, unknown: 'fail' } as const;
const { coverage } = await propertyTest(cartMachine, {
  events,
  sut: cartSut,
  maxRuns: 100,
  until: requiredCoverage
});
assertTestCoverage(coverage, requiredCoverage);
```

`formatTestCoverageJUnit()`, `formatTestCoverageHTML()`, and
`testCoverageToJSON()` write the coverage as CI artifacts.

## Invoked actors and delays

By default the machine is stepped with [`transition()`](utilities.md), so invoked actors never start and `after` delays never fire. Set `mode: 'executed'` to run it as an actor on a simulated clock, and replace each service with a generated outcome. Here `orderMachine` invokes a `chargeCard` actor in its `charging` state and leaves that state `after` 5 seconds:

```ts
await propertyTest(orderMachine, {
  mode: 'executed',
  outcomes: {
    chargeCard: fc.oneof(
      fc.record({ ok: fc.constant(true as const), output: fc.record({ id: fc.string() }) }),
      fc.record({ ok: fc.constant(false as const), error: fc.constant('declined') })
    )
  },
  events: { SUBMIT: fc.constant({}) },
  commands: { advance: fc.integer({ min: 1_000, max: 10_000 }) }
});
```

fast-check chooses whether each charge succeeds or fails, when the result arrives, and how far the clock moves, and shrinks all three. No real service is called.

## Next steps

- [Work through the full cart example](https://github.com/statelyai/test/tree/main/examples/property-testing-cart), including invoked actors and a replayed failure.
- [Test a web page with Playwright](https://stately.ai/docs/packages/test/playwright).
- [Derive event generators from Zod or Effect schemas](https://stately.ai/docs/packages/test/events#derive-event-generators-from-schemas).
- [Run model tests with Vitest](https://stately.ai/docs/packages/test/vitest) using `it.model` and `test.paths`.
- [Test concurrency](https://stately.ai/docs/packages/test/concurrency) with a scheduler, linearizability checks, and concurrent rounds.
- [Check liveness and reachability](https://stately.ai/docs/packages/test/temporal-properties#check-liveness-and-reachability) with temporal properties.
- [Steer exploration](https://stately.ai/docs/packages/test/exploration) toward rare states with frontiers, swarms, and targets.
- [Record an offline regression suite](https://stately.ai/docs/packages/test/failures#record-an-offline-regression-suite) and replay it in CI.
- [Test transitions and actors directly](testing.md).
- [Work through the checkout example](https://github.com/statelyai/test/tree/main/examples/model-based-testing), which runs every simple path and random sequences against a plain class.

## Source-backed transition coverage

The experimental `createSourceCoverageSession` adapter connects v6 execution
to source instrumentation from `@statelyai/sdk/source-coverage`. Use
`@statelyai/graph` to plan, reduce, shrink and replay witnesses against the
independently extracted source obligation universe.

```ts
import { createSourceCoverageSession } from '@statelyai/test';
import { getSourceCoverageWitnesses } from '@statelyai/graph';

// `machine` and `control` come from the instrumented module. Give every
// campaign the exact runtime identity installed in its execution environment.
const result = await getSourceCoverageWitnesses({
  manifest,
  createSession: (input) => createSourceCoverageSession(machine, control, {
    input,
    runtimeId: 'xstate@6.0.0-alpha.70',
    validateEvent: (event, snapshot) => {
      // Supply real payload validation or a host model-event policy here.
      // Type-only schemas cannot validate payload fields.
    }
  }),
  events: [{ type: 'START' }, { type: 'PAY', amount: 5 }],
  maxDepth: 20,
  maxExecutions: 10000
});

if (!result.report.complete) {
  console.log(result.report.uncovered);
}
```

Importing an instrumented module executes application code; use a trusted test
host. Each session calculates a step once and attributes outcomes from that same
calculation. It restores the previous file-local observer even when calculation
or a check throws. Effects and asynchronous actors are not executed by this
adapter. Supply modeled service outcomes or use an executed SUT harness when
checking integration behavior.

The optional `check(snapshot, event)` callback must be synchronous and treat
snapshots as immutable. It runs for the initial snapshot with `event` set to
`undefined`, and after each event calculation. Returning a promise or another
thenable throws during initialization or rejects the step. Async event validation
remains supported through `validateEvent`. Await each `step()` before starting
another; overlapping calls are rejected.

A failed check or snapshot serialization leaves the last accepted model snapshot
unchanged and returns no coverage result. The adapter cannot undo external work
started by a callback. Reset any SUT changed by a callback before retrying the
comparison.

Source outcomes distinguish separate return sites and finite conditional target
alternatives, even when destinations coincide. Refusals are reported separately
from taken transitions. This criterion does not enumerate every context value,
condition combination, event sequence or concurrent schedule. A complete source
coverage report requires complete extraction and an execution witness for each
required outcome. A search budget being exhausted is not evidence of
unreachability. Witnesses are bound to source and runtime identity and must be
replayed by the execution host; reading a JSON claim alone does not re-execute it.
