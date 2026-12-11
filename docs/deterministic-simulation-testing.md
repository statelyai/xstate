---
title: Deterministic simulation testing
description: Run @xstate/test against a system under test on fake timers, Effect's TestClock, fast-check's scheduler, or a deterministic simulation runtime such as tear.
---

A deterministic simulation runtime controls the things that make a test flaky: time, randomness, the order of async tasks, and sometimes the network. When `@xstate/test` drives a system under test (SUT) on such a runtime, a failing run replays exactly: the same events, the same clock, and the same random draws.

The machine still decides what is correct. The runtime decides what time it is and which task runs next. `@xstate/test` connects the two through the [`sut` session](https://github.com/statelyai/xstate/tree/next/packages/xstate-test#sut).

## What each runtime controls

| Runtime                                                       | Controls                                                                                            | Connect it through               |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------- |
| Vitest fake timers, `@sinonjs/fake-timers`, Jest fake timers  | `setTimeout`, `setInterval`, `Date`                                                                 | `advance(ms)`                    |
| Effect `TestClock`                                            | Effect's clock and `Effect.sleep`                                                                   | `advance(ms)`                    |
| fast-check scheduler (`scheduler: true`)                      | The order of async work routed through it                                                           | `withScheduledSut()`             |
| [tear](https://github.com/anomalyco/tear) `@anomaly/tear/dst` | Timers, `Date`, `Math.random`, SQLite and loopback network, through its Bun, Vitest, or Jest runner | `advance(ms)` and `context.seed` |

## The contract

Each run calls `sut.create(context)` and disposes the session at the end. On a deterministic runtime:

1. **Reset the world in `create()`.** Start fresh fake timers, a fresh runtime, or reseed the simulation, so no state leaks from the previous run.
2. **Seed the runtime with `context.seed`.** Every run gets its own 32-bit seed. Shrink attempts reuse the failing run's seed, and the failure's `fixture` records it, so `replayTest()` passes the same seed again.
3. **Move the runtime's clock in `advance(ms)`.** In `mode: 'executed'`, the runner calls `advance(ms)` with the same amount it moves the model's clock. That covers generated `advance` commands and the `after` steps `testPaths()` walks. Return `[]`. The model's own clock decides which delayed transitions fire.
4. **Clean up in `dispose()`.** Restore real timers and dispose the runtime.

## The model

These examples check an autosave against one machine. Edits are saved once no edit has happened for one second:

```ts
import { createMachine, types } from "xstate";

export const autosaveMachine = createMachine({
  schemas: {
    context: types<{ edits: number; saved: number }>(),
    events: { EDIT: types<{}>() },
  },
  context: { edits: 0, saved: 0 },
  initial: "clean",
  states: {
    clean: {
      on: {
        EDIT: ({ context }) => ({
          target: "dirty",
          context: { ...context, edits: context.edits + 1 },
        }),
      },
    },
    dirty: {
      on: {
        EDIT: ({ context }) => ({
          target: "dirty",
          reenter: true,
          context: { ...context, edits: context.edits + 1 },
        }),
      },
      after: {
        1000: ({ context }) => ({
          target: "clean",
          context: { ...context, saved: context.edits },
        }),
      },
    },
  },
});
```

The implementation calls the global `setTimeout` directly. It doesn't take a clock as a parameter, because the runtime decides what time it is:

```ts
class Autosave {
  edits = 0;
  saved = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  edit() {
    this.edits++;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.saved = this.edits;
    }, 1000);
  }
}
```

## Fake timers

```ts
import * as fc from "fast-check";
import { vi } from "vitest";
import { propertyTest } from "@xstate/test";

await propertyTest(autosaveMachine, {
  mode: "executed",
  events: { EDIT: fc.constant({}) },
  commands: { advance: fc.integer({ min: 100, max: 1500 }) },
  sut: {
    create: () => {
      vi.useFakeTimers();
      const app = new Autosave();
      return {
        send: () => app.edit(),
        read: () => ({ edits: app.edits, saved: app.saved }),
        advance: (ms) => {
          vi.advanceTimersByTime(ms);
          return [];
        },
        dispose: () => {
          vi.useRealTimers();
        },
      };
    },
    projectModel: (snapshot) => snapshot.context,
  },
});
```

The runner settles executed-mode steps with the timer functions that existed when `@xstate/test` was loaded, so installing fake timers inside `create()` doesn't stall it. `testPaths()` takes the same `sut` and walks the `after` transition, moving both clocks to the timer's due time.

## Effect `TestClock`

Build a runtime with `TestClock.layer()` for each run, and move it with `TestClock.adjust`:

```ts
import { Effect, Fiber, ManagedRuntime } from "effect";
import * as TestClock from "effect/testing/TestClock";

const sut = {
  create: () => {
    const runtime = ManagedRuntime.make(TestClock.layer());
    const state = { edits: 0, saved: 0 };
    let pending: Fiber.Fiber<void> | undefined;
    return {
      send: () =>
        runtime.runPromise(
          Effect.gen(function* () {
            state.edits++;
            if (pending) yield* Fiber.interrupt(pending);
            pending = yield* Effect.forkDetach(
              Effect.sleep("1 second").pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    state.saved = state.edits;
                  }),
                ),
              ),
            );
          }),
        ),
      read: () => ({ ...state }),
      advance: async (ms: number) => {
        await runtime.runPromise(TestClock.adjust(ms));
        return [];
      },
      dispose: () => runtime.dispose(),
    };
  },
  projectModel: (snapshot) => snapshot.context,
};
```

## fast-check's scheduler

`scheduler: true` gives each run an `fc.scheduler()`, and `withScheduledSut()` routes the session's calls through it. The SUT's own async work is reordered only when it goes through `getCurrentScheduler()`. A failing ordering is recorded in `failure.replay.data.scheduler`. See [Test concurrency](https://github.com/statelyai/xstate/tree/next/packages/xstate-test#test-concurrency).

## tear

[tear](https://github.com/anomalyco/tear) runs test files on a deterministic runtime. Under its Bun preload, or its Vitest or Jest runner, timers, `Date`, `Math.random` and SQLite are virtual, and `@anomaly/tear/dst` controls them. Reseed it with the run's seed in `create()`, and advance it in `advance()`:

```ts
// autosave.dst.test.ts, run with bun test and
// preload = ["@anomaly/tear/bun/preload"] in bunfig.toml
import { test } from "bun:test";
import * as fc from "fast-check";
import { dst } from "@anomaly/tear/dst";
import { propertyTest } from "@xstate/test";

test("autosave", async () => {
  await propertyTest(autosaveMachine, {
    mode: "executed",
    events: { EDIT: fc.constant({}) },
    commands: { advance: fc.integer({ min: 100, max: 1500 }) },
    sut: {
      create: ({ seed }) => {
        dst.configure({ seed: BigInt(seed) }); // resets the clock and the RNG
        const app = new Autosave();
        return {
          send: () => app.edit(),
          read: () => ({ edits: app.edits, saved: app.saved }),
          advance: async (ms) => {
            await dst.advanceMs(ms);
            return [];
          },
        };
      },
      projectModel: (snapshot) => snapshot.context,
    },
  });
});
```

Without the reseed, the runtime's random draws carry over from the runs before. A failure found mid-campaign then doesn't reproduce from its fixture, because the SUT draws different numbers on replay.

tear also runs tests of its own that drive real processes, a browser, or Workers, with tear as their network and scheduler. To use a machine as the oracle for those, see [tear's documentation](https://github.com/anomalyco/tear/tree/dev/web/book/src/content/docs).

## Replay a failure

The failure's `fixture` records the events, the clock advances, and the run's seed. Replaying it re-creates the session with the same `context.seed`. Passing `failure.replay`'s `seed`, `path` and `replayPath` back to `propertyTest()` restores the seed as well:

```ts
import { replayTest } from "@xstate/test";

await replayTest(autosaveMachine, failure.fixture, { sut });
```

## Next steps

- [Model-based testing](model-based-testing.md)
- [Delays](delays.md)
- [The `@xstate/test` README](https://github.com/statelyai/xstate/tree/next/packages/xstate-test#readme)
