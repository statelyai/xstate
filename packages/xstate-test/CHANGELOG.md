# @xstate/test

## 2.0.0-beta.10

### Patch Changes

- fd62350: `@xstate/test` is now [`@statelyai/test`](https://github.com/statelyai/test), published from its own repository. It tests any app against a model (a React app, a web page through Playwright, an HTTP API, a CLI), not only apps built with XState. The API and every entry point are unchanged:
  
  ```diff
  - import { propertyTest, testPaths } from '@xstate/test';
  - import { createPlaywrightSut } from '@xstate/test/playwright';
  + import { propertyTest, testPaths } from '@statelyai/test';
  + import { createPlaywrightSut } from '@statelyai/test/playwright';
  ```
  
  `@xstate/test` is deprecated. It re-exports `@statelyai/test` from each entry point (`/paths`, `/schema`, `/effect-schema`, `/vitest`, `/playwright`) so existing imports keep working, and it will be removed in the next major version. Saved failures stay in `.xstate-test/`.

## 2.0.0-beta.9

### Minor Changes

- 43e9bb6: `propertyTest()` accepts `roundOrder: 'sent'` for concurrency rounds. By default any order of a round's events may explain what the SUT did; with `'sent'`, only the order the events were sent in does. Use it for a SUT that acts on each call when it is made, such as an in-process object, to catch one that drops or reorders calls made in the same tick.
  
  ```ts
  await propertyTest(cacheMachine, {
    concurrency: 3,
    roundOrder: "sent",
    events,
    sut,
  });
  ```

## 2.0.0-beta.8

### Minor Changes

- 18849a6: `propertyTest()` can now check the SUT's replies and run events concurrently.
  
  - `sut.accepted(result, event)` reads `send()`'s result and must return `true` for events the model handles and `false` for off-model ones. A SUT that says `ok` to a forbidden request (or refuses an allowed one) now fails, even when its state does not change.
  - `concurrency: 2` (up to 4, `mode: 'pure'`) generates rounds of events sent in the same tick. A round passes when some order of its events explains the replies and the observation, which finds races such as check-then-write.
  
  ```ts
  await propertyTest(bookingMachine, {
    mode: 'pure',
    concurrency: 2,
    events,
    sut: {
      create: () => {
        const service = createBookingService();
        return {
          send: (event) => service[event.type](event), // returns { ok, reason? }
          read: () => service.view()
        };
      },
      accepted: (result) => (result as { ok: boolean }).ok,
      projectModel: (snapshot) => project(snapshot.context)
    }
  });
  ```
- 18849a6: `propertyTest()` now reports steps that send an event the model would not accept as off-model. When the SUT has `read` and `projectModel`, these steps check that its observation does not change, so it ignores the event too. Failure traces mark them `(off-model)`, and `coverage.offModelSteps` counts them.
  
  A new per-event `offModel` option says how the SUT handles such an event:
  
  ```ts
  await propertyTest(machine, {
    events: {
      STOP: fc.constant({}), // 'ignored' (default): the send succeeds and nothing changes
      CHECKOUT: { generate: fc.constant({}), offModel: 'rejected' }, // the send may throw; nothing may change
      PAY: { generate: fc.constant({}), offModel: 'unsendable' } // never sent off-model (e.g. a disabled button)
    },
    sut
  });
  ```
  
  To set how many generated steps are off-model, pass `offModelRatio` (0 to 1):
  
  ```ts
  await propertyTest(machine, { offModelRatio: 0.3, maxCommands: 60, events, sut });
  ```

## 2.0.0-beta.7

### Minor Changes

- b6b55c4: Define a typed handler for each model event with `createSut(logic, config)`. Return an `events` map alongside hooks such as `read` and `settle` from `create()`. Each handler gets its event's payload and the step context.
  
  ```ts
  const sut = createSut(counterMachine, {
    create: () => {
      const counter = createCounter();
      return {
        events: {
          ADD: ({ amount }) => counter.add(amount),
          RESET: () => counter.reset()
        },
        read: () => counter.value
      };
    },
    projectModel: (snapshot) => snapshot.context.count
  });
  ```

## 2.0.0-beta.6

### Minor Changes

- 2d824e4: When `testPaths()` uses edge traversal, it collects named machine invariant and transition postcondition violations with their event traces while continuing to explore sibling branches.

## 2.0.0-beta.5

### Minor Changes

- d3da571: Coverage now reports which branch of a function transition ran. The new `transitionTargets` dimension records each transition with the target state nodes it resolved to, so a function transition that returns different targets gets one id per branch:
  
  ```ts
  const { coverage } = await testPaths(checkoutMachine, { fromEvents });
  
  coverage.transitionTargets.covered;
  // ['["transitionTarget","checkout.review","PLACE_ORDER",0,["checkout.confirmed"]]', ...]
  
  assertTestCoverage(coverage, { transitionTargets: 1 });
  ```
  
  Static transitions are declared up front with their config targets. Function transition branches appear once a run takes them.
  
  State nodes and transitions that are reachable only through function transitions are no longer reported as `unknown` after a run visits them. A visited state node, the state nodes reachable from it through config targets, and the transitions out of them are reported as `uncovered` until a run covers them.
  
  Static reachability now treats the ancestors of a nested transition target as active, so their transitions are no longer reported as `unreachable` or `unknown`. State nodes that a `start` snapshot activates, and state nodes a run passes through within one step, also count as visited for reachability.

### Patch Changes

- b26ff57: Add `unknown: 'fail'` to coverage assertions and coverage-based stop conditions. A gated dimension with unknown entries cannot pass.
  
  ```ts
  assertTestCoverage(coverage, {
    transitions: 1,
    stateNodes: 1,
    unknown: 'fail'
  });
  ```
  
  Use `strictReplay: true` with `fromEvents` to reject unhandled events before the system under test starts. Supply `strictReplay.allowUnhandled` for intentional no-ops.
  
  Use `assertTestCoverage(coverage, { sutComparisons: 1 })` to require at least one observation comparison. Playwright sessions release listeners and tracing when reset fails.
- 001502b: `testPaths()` from `@xstate/test/paths` now accepts `failures: true` and `failures: { dir, replay, key }`, the same as `testPaths()` from `@xstate/test`. Before, those values threw `failureStore.load is not a function`.
  
  ```ts
  import { testPaths } from '@xstate/test/paths';
  
  await testPaths(machine, { events, sut, failures: true });
  ```
- 71b6b6d: `testPaths()` failure replay fixes:
  
  - A path that diverges from its planned states is no longer saved by `failures`, and its error has no `fixture`. Replaying a fixture does not compare the run with the planned path, so a saved divergence replayed as a pass and was deleted as fixed.
  - With `failures: { replay: 'only', key }`, saved failures replay even when path planning fails, for example when traversal exceeds `limit`. Without an explicit `key`, a planning failure still throws, because the default key depends on the planned paths.

## 2.0.0-beta.4

### Minor Changes

- 4a5b7bd: Add experimental `createSourceCoverageSession(machine, control, { runtimeId })` for instrumented v6 source coverage. Sessions collect source outcomes and static microstep identities from a single calculation, preserve refusal observations, support event validation and SUT checks, and leave external effects unexecuted. Pair sessions with source manifests from `@statelyai/sdk/source-coverage` and witness planning/replay from `@statelyai/graph`.
  
  SUT checks are synchronous; promise-returning checks fail instead of reporting coverage early. Failed checks leave the last accepted model snapshot unchanged. Await each session step before starting another.

### Patch Changes

- c67e53a: Add a `generate` option to `xstate test` to sample event payloads and one startup input from JSON Schemas embedded in a machine definition. Set a seed to reproduce sampling or supply explicit cases for individual event types.
  
  Effect Schema string generators honor Unicode code point bounds. Generators report an error when a refinement rejects 1,000 consecutive candidates.
- 40151a1: `createPlaywrightSut(page)` accepts a `Page` from `@playwright/test` 1.64 and later, where `page.context().tracing.start()` returns `Promise<Disposable>`.

## 2.0.0-beta.3

### Minor Changes

- e67ce38: Use `testPaths(machine, { cases })` to exercise exact payloads for enabled
  events, including events that lead to the same state. Set `checkUnhandled`
  per event to verify that the implementation ignores it where the machine
  has no enabled transition.
  
  ```ts
  await testPaths(machine, {
    cases: { APPROVE: [{ script: 0 }] },
    checkUnhandled: { APPROVE: true },
    sut
  });
  ```
  
  Use `createTestModel()` to test and replay a standalone specification written
  with TypeScript functions.

## 2.0.0-beta.2

### Minor Changes

- 2ca7466: Add a SUT session `receive({ signal })` hook for live model-based tests. Let an observed event advance the model and determine which inputs the test can send next. Replay fixtures check the recorded output and report when the SUT takes a different legal branch.
- e2af1dc: Add experimental `cover` support to `testPaths()`. Define named step predicates or consecutive step sequences to find and run walks that collectively cover them. The planner prefers fewer SUT sessions, then fewer events. Set `maxPaths` to cap the number of sessions.
  
  ```ts
  await testPaths(model, {
    sut,
    cover: {
      requirements: {
        consecutiveUndos: [
          ({ event }) => event.type === 'UNDO',
          ({ event }) => event.type === 'UNDO'
        ]
      }
    }
  });
  ```
- e2af1dc: Import from `@xstate/test/paths` to generate and run deterministic test paths or replay fixtures without installing fast-check.
  
  ```ts
  import { testPaths } from '@xstate/test/paths';
  
  await testPaths(machine, { pathGenerator: 'shortest', sut });
  ```

### Patch Changes

- 268d54e: Preserve the original error when the test adapter's `send()` throws or rejects. The failure trace shows the completed steps and the attempted event, and the replay fixture retries the failed send.

## 2.0.0-beta.1

### Major Changes

- 3cbcc3f: Serialized output no longer uses field names that start with `$` or `_`. Stores such as Convex reject both prefixes, and MongoDB restricts `$`-prefixed field names, so persisted snapshots, `systemTransition` snapshots and effect descriptors could not be stored without rewriting them.
  
  | Before                    | After                    | Where                                                                                                      |
  | ------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------- |
  | `{ $actor: address, incarnation }` | `{ '@actor': address, incarnation }` | `SerializedActorRef`: persisted context, `systemTransition` snapshots, effect descriptors, `sendTo` targets, dead letters, `@xstate/effect` actor `toJSON()` |
  | `_nextTimerId`            | `nextTimerId`            | Persisted snapshots, `systemTransition` snapshots                                                          |
  | `_nextActorIds`           | `nextActorIds`           | Persisted snapshots, `systemTransition` snapshots                                                          |
  | `_stateInputs`            | `stateInputs`            | `systemTransition` snapshots (persisted snapshots already used `stateInputs`)                              |
  | `{ $error: name, message }` | `{ '@error': name, message }` | `systemTransition` snapshots, `@xstate/test` traces                                                        |
  | `{ $stateNode: id }`, `{ $systemMapper: key }` | `{ '@stateNode': id }`, `{ '@systemMapper': key }` | `systemTransition` snapshots                                                                        |
  
  ```ts
  // Before
  { $actor: 'order/worker', incarnation: 'a:1' }
  // After
  { '@actor': 'order/worker', incarnation: 'a:1' }
  ```
  
  `snapshot.toJSON()` no longer includes the private `_nextTimerId` and `_nextActorIds` counters.
  
  Snapshots written by `6.0.0-beta.1` with the old field names still restore: `restoreActor`, `restoreMachineSnapshot` and `systemTransition` read both shapes. New snapshots use only the new names. Schemas that validate persisted snapshots (for example with `machineVersions`) must use the new names.

## 2.0.0-beta.0

### Patch Changes

- 6cf6982: XState v6 enters beta. No further breaking changes are planned for APIs tagged `@public`; any that are needed will be called out with a migration path. APIs tagged `@experimental` may still change.

## 2.0.0-alpha.4

### Major Changes

- 5b6df81: `@xstate/test/effect-schema` now requires stable Effect 4 (`effect@^4.0.0`). `fromEffectSchema()` builds fast-check arbitraries from the schema's AST. It supports primitives, literals, enums, unions, arrays, tuples, structs with optional properties, records with string keys, and refinements. Unsupported nodes such as `Schema.Date` throw an error naming the node. Pass `override` to supply an arbitrary for them:
  
  ```ts
  import * as fc from 'fast-check';
  import * as Schema from 'effect/Schema';
  import { fromEffectSchema } from '@xstate/test/effect-schema';
  
  fromEffectSchema(Schema.Struct({ at: Schema.Date }), {
    override: (ast) =>
      ast._tag === 'Declaration' ? fc.date({ noInvalidDate: true }) : undefined
  });
  ```
- 5b6df81: The `@xstate/test` entry point no longer exports the internal types `PropertyExecutionConfig` and `PropertyTargetObservation`.
  
  The `vitest` peer dependency now accepts Vitest 3 and Vitest 4.

## 2.0.0-alpha.3

### Major Changes

- d2c518b: Names are consistent:
  
  | Before                   | After                     |
  | ------------------------ | ------------------------- |
  | `createFailureDatabase`  | `createTestFailureStore`  |
  | `FailureDatabaseOptions` | `TestFailureStoreOptions` |
  | `serializeTestSuite`     | `testSuiteToJSON`         |
  | `ModelTestFailure`       | `ModelTestFailureError`   |
  
  `testSuiteToJSON` still returns the JSON string that `parseTestSuite` reads. The error's `name` is now `'ModelTestFailureError'`.

## 2.0.0-alpha.2

### Patch Changes

- dd5eb47: Preserve transition coverage identity when microsteps contain resolved function-target records.

## 2.0.0-alpha.1

### Major Changes

- 97e9166: `@xstate/test` 2.0 is model-based and property-based testing for XState v6,
  built on fast-check. A state machine is the model: `@xstate/test` generates
  event sequences from it, sends each sequence to the machine and to the system
  under test (SUT), and fails when the two disagree or a declared property stops
  holding. All exports are experimental. `xstate` and `fast-check` are required
  peer dependencies.
  
  `propertyTest()` generates random event sequences and shrinks a failing one to
  a minimal counterexample. fast-check options (`seed`, `numRuns`,
  `maxCommands`, …) are top-level options:
  
  ```ts
  import * as fc from 'fast-check';
  import { propertyTest } from '@xstate/test';
  
  await propertyTest(cartMachine, {
    numRuns: 100,
    events: {
      ADD: fc.record({ sku: fc.constantFrom('apple', 'pear') }),
      CHECKOUT: fc.constant({})
    },
    sut: {
      create: () => {
        const cart = createCart();
        return {
          send: (event) => {
            if (event.type === 'ADD') cart.add(event.sku);
          },
          read: () => cart.items()
        };
      },
      projectModel: (snapshot) => snapshot.context.items
    },
    invariant: ({ snapshot }) => {
      expect(Object.values(snapshot.context.items).every((n) => n > 0)).toBe(true);
    }
  });
  ```
  
  `testPaths()` walks the machine's state graph and runs every path it finds. It
  takes the same `events`, `sut`, `states`, `invariant`, and `reference` options:
  
  ```ts
  import { testPaths } from '@xstate/test';
  
  await testPaths(cartMachine, { pathGenerator: 'simple', events, sut: cartSut });
  ```
  
  `pick()` builds an event case whose payload comes from the current snapshot.
  The case is skipped when there is nothing to pick:
  
  ```ts
  import { pick } from '@xstate/test';
  
  await propertyTest(cartMachine, {
    events: {
      REMOVE: pick(
        (snapshot) => Object.keys(snapshot.context.items),
        (sku) => ({ sku })
      )
    },
    sut: cartSut
  });
  ```
  
  A failure throws `ModelTestFailure`, with the trace, the fast-check seed, and a
  JSON-safe `fixture`. `replayTest()` replays a fixture without generating
  anything. `failures: true` saves failing fixtures to `.xstate-test` and replays
  them before the next campaign:
  
  ```ts
  import { ModelTestFailure, replayTest } from '@xstate/test';
  
  await expect(
    replayTest(cartMachine, fixture, { sut: cartSut })
  ).rejects.toBeInstanceOf(ModelTestFailure);
  
  await propertyTest(cartMachine, { events, sut: cartSut, failures: true });
  ```
  
  Both functions resolve with a `coverage` object: state nodes, transitions,
  transition pairs, event types, `meta.requirements`, labels, and temporal
  properties. `formatTestCoverage()` renders it as text or markdown;
  `formatTestCoverageJUnit()`, `formatTestCoverageHTML()`, and
  `testCoverageToJSON()` export it; `assertTestCoverage()` enforces thresholds:
  
  ```ts
  import { assertTestCoverage, formatTestCoverage } from '@xstate/test';
  
  const { coverage } = await propertyTest(cartMachine, { events, sut: cartSut });
  console.log(formatTestCoverage(coverage));
  assertTestCoverage(coverage, { transitions: 1, stateNodes: 1 });
  ```
  
  `generateTestSuite()` keeps a small set of fixtures from a passing campaign
  that preserves its coverage. `serializeTestSuite()` and `parseTestSuite()`
  store it, and `describeTestSuite()` registers one test per fixture:
  
  ```ts
  import { describeTestSuite, generateTestSuite } from '@xstate/test';
  
  const suite = await generateTestSuite(cartMachine, {
    seed: 1,
    numRuns: 200,
    events,
    sut: cartSut
  });
  describeTestSuite(suite, cartMachine, { invariant: () => {}, sut: cartSut });
  ```
  
  `@xstate/test/vitest` registers a model test in one call. `it.model` runs
  `propertyTest()` and `it.paths` runs `testPaths()`; failures are saved per
  test:
  
  ```ts
  import { it } from '@xstate/test/vitest';
  
  it.model('the cart matches the model', cartMachine, { events, sut: cartSut });
  ```
  
  `@xstate/test/playwright` provides `createPlaywrightSut()`, a `sut` that drives
  a Playwright page:
  
  ```ts
  import { createPlaywrightSut } from '@xstate/test/playwright';
  
  await propertyTest(formMachine, {
    events,
    sut: createPlaywrightSut(page, {
      reset: async (page) => {
        await page.goto('/');
      },
      events: { NEXT: (page) => page.click('#next') },
      read: async (page) => ({ step: await page.locator('#step').textContent() }),
      projectModel: (snapshot) => ({ step: String(snapshot.value) })
    })
  });
  ```
  
  Event generators are derived from the machine's `schemas.events` for every
  event type `events` does not configure. Zod schemas are supported directly,
  and Effect Schemas through `@xstate/test/effect-schema`. Pass
  `deriveEvents: false` to turn this off:
  
  ```ts
  import * as z from 'zod';
  
  const counterMachine = createMachine({
    schemas: { events: { INC: z.object({ by: z.number().int().min(1).max(5) }) } },
    context: { count: 0 },
    on: {
      INC: ({ context, event }) => ({ context: { count: context.count + event.by } })
    }
  });
  
  await propertyTest(counterMachine, {
    invariant: ({ snapshot }) => {
      expect(snapshot.context.count).toBeGreaterThanOrEqual(0);
    }
  });
  ```
