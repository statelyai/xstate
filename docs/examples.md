---
title: Examples
description: Runnable XState projects, grouped by what they demonstrate.
---

Run an example from a checkout of the XState repository. For example, start the browser-based fetch demo from the repository root:

```bash
pnpm install
pnpm --filter @xstate/example-fetch dev
```

Open the local URL printed by Vite. For other examples, check the project's README for the start command and any service dependencies.

## Start here

- [counter](https://github.com/statelyai/xstate/tree/next/examples/counter): the smallest useful machine: `increment` and `decrement` transitions updating one context value, wired to plain DOM.
- [toggle](https://github.com/statelyai/xstate/tree/next/examples/toggle): two states and one event, with no context at all.
- [fetch](https://github.com/statelyai/xstate/tree/next/examples/fetch): `idle` / `loading` / `success` / `failure` around `createAsyncLogic(...)` invoked by the `loading` state.

## UI patterns

- [stopwatch](https://github.com/statelyai/xstate/tree/next/examples/stopwatch): `createCallbackLogic(...)` invoked by the `running` state sends a tick every 10ms; leaving the state clears the interval.
- [timer](https://github.com/statelyai/xstate/tree/next/examples/timer): the same ticking pattern, plus events that adjust the duration while the timer is stopped.
- [tiles](https://github.com/statelyai/xstate/tree/next/examples/tiles): a sliding tile puzzle with named guards deciding whether two tiles are adjacent.
- [snake-react](https://github.com/statelyai/xstate/tree/next/examples/snake-react): a game loop as an invoked callback actor, with the whole board in context.
- [tic-tac-toe-react](https://github.com/statelyai/xstate/tree/next/examples/tic-tac-toe-react): turn taking and win detection in a `playing` state, with a `RESET` transition on the machine root.
- [todomvc-react](https://github.com/statelyai/xstate/tree/next/examples/todomvc-react): the TodoMVC spec, with the todo list and the active filter held in context.
- [friends-list-react](https://github.com/statelyai/xstate/tree/next/examples/friends-list-react): a parent machine that spawns one child actor per friend and keeps their refs in context.
- [trivia-game-example](https://github.com/statelyai/xstate/tree/next/examples/trivia-game-example): a quiz whose navigation actions are supplied with `machine.provide(...)` so the machine stays free of router imports.

## 7GUIs

Ports of the [7GUIs](https://eugenkiss.github.io/7guis/) benchmark tasks, in React and Vue:

- [7guis-counter-react](https://github.com/statelyai/xstate/tree/next/examples/7guis-counter-react) and [7guis-counter-vue](https://github.com/statelyai/xstate/tree/next/examples/7guis-counter-vue): the counter task.
- [7guis-temperature-react](https://github.com/statelyai/xstate/tree/next/examples/7guis-temperature-react) and [7guis-temperature-vue](https://github.com/statelyai/xstate/tree/next/examples/7guis-temperature-vue): two fields that convert into each other without looping.
- [7guis-flight-booker-react](https://github.com/statelyai/xstate/tree/next/examples/7guis-flight-booker-react): trip type, date validation and a booking request as invoked async logic.

## XState Store

[XState Store](choose-xstate.md) examples, for state that needs events but not states:

- [store-counter-react](https://github.com/statelyai/xstate/tree/next/examples/store-counter-react): compare a shared module-level store with a per-component store created by `useStore`.
- [store-undo-redo](https://github.com/statelyai/xstate/tree/next/examples/store-undo-redo): undo an edit and redo it with snapshot history.
- [store-tic-tac-toe](https://github.com/statelyai/xstate/tree/next/examples/store-tic-tac-toe): a full game in one store, including derived win and draw outcomes.

## Backends and persistence

- [express-workflow](https://github.com/statelyai/xstate/tree/next/examples/express-workflow): an Express API that starts a workflow, restores it from a persisted snapshot on each request, sends the event and persists the result. The pattern behind [backend workflows](backend-workflows.md).
- [persisted-donut-maker](https://github.com/statelyai/xstate/tree/next/examples/persisted-donut-maker): a multi-step recipe machine whose snapshot is written to disk and restored on the next run.
- [mongodb-persisted-state](https://github.com/statelyai/xstate/tree/next/examples/mongodb-persisted-state): the same machine with MongoDB as the snapshot store, plus a queue that serializes writes.
- [mongodb-credit-check-api](https://github.com/statelyai/xstate/tree/next/examples/mongodb-credit-check-api): a credit check API where each external service is `createAsyncLogic(...)` with a Zod input schema.

## Workflow patterns

| Task | Behavior to inspect |
| --- | --- |
| [Run tasks concurrently](https://github.com/statelyai/xstate/tree/next/examples/pattern-parallel-branches) | Wait for every parallel region to finish before continuing. |
| [Expire an order](https://github.com/statelyai/xstate/tree/next/examples/pattern-deadline-timeout) | Cancel an order when its deadline passes, regardless of the active child state. |
| [Wait for approval](https://github.com/statelyai/xstate/tree/next/examples/pattern-long-running-approval) | Send reminders and handle an approval that never arrives. |
| [Collect bids](https://github.com/statelyai/xstate/tree/next/examples/pattern-event-accumulation) | Accumulate bids in context until the bidding window closes. |
| [Retry a task](https://github.com/statelyai/xstate/tree/next/examples/pattern-retry-policy) | Increase the delay between attempts and stop after the retry limit. |
| [Poll a job](https://github.com/statelyai/xstate/tree/next/examples/pattern-polling) | Check the job status and wait between requests. |
| [Handle a partial failure](https://github.com/statelyai/xstate/tree/next/examples/pattern-per-item-error-handling) | Spawn one actor per item so siblings can finish when one item fails. |
| [Scan media files](https://github.com/statelyai/xstate/tree/next/examples/workflow-media-scanner) | Pass the output of one invoked task to the next. |

## Next steps

- [Get running with the quick start](quick-start.md).
- [Build your first machine step by step](your-first-machine.md).
- [Use XState with your framework](frameworks.md).
- [Migrate an existing v5 codebase](xstate-v5-to-v6.md).
