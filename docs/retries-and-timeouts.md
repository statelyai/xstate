---
title: Add retries and timeouts
description: Retry failed work and handle work that takes too long.
---

Put retry behavior in the state machine so every retry follows the same rules.

```ts
const requestMachine = createMachine({
  context: { attempts: 0 },
  initial: 'loading',
  states: {
    loading: {
      invoke: {
        src: request,
        timeout: 5_000,
        onDone: { target: 'success' },
        onError: ({ context }) => {
          if (context.attempts >= 2) return { target: 'failure' };
          return {
            target: 'waitingToRetry',
            context: { attempts: context.attempts + 1 }
          };
        },
        onTimeout: { target: 'timedOut' }
      }
    },
    waitingToRetry: { after: { 1_000: { target: 'loading' } } },
    success: { type: 'final' },
    failure: {},
    timedOut: {}
  }
});
```

`timeout` limits the invocation. `onTimeout` is required when an invocation has a timeout. The delayed transition makes the pause between attempts visible: `waitingToRetry` is a state you can show a spinner for, assert in a test and see in a visualization.

## Failure and deadline are different outcomes

A request that fails and a request that never answers are different outcomes, and usually need different handling.

- An invocation `timeout` takes its own `onTimeout` transition. In this example, entering `timedOut` exits `loading` and stops the child. A targetless timeout handler leaves the child running unless it explicitly stops it.
- Async logic with its own `timeout` aborts its `AbortSignal` and errors. That error arrives at `onError`, where `error instanceof TimeoutError` distinguishes it from a request that answered with a failure.

```ts
import { TimeoutError } from 'xstate';

onError: ({ context, event }) => {
  if (event.error instanceof TimeoutError) return { target: 'timedOut' };
  return { target: 'waitingToRetry', context: { attempts: context.attempts + 1 } };
}
```

See [timeouts](timeouts.md) for where each `timeout` can be declared.

## Exponential backoff

Repeated immediate retries add load to a service that is already failing. Back off between attempts by making the delay a function of the attempt count. A [named delay](delays.md) can be a function of context:

```ts
const requestMachine = createMachine({
  context: { attempts: 0 },
  delays: {
    backoff: ({ context }) => Math.min(30_000, 2 ** context.attempts * 1_000)
  },
  initial: 'loading',
  states: {
    loading: {
      invoke: {
        src: request,
        onDone: { target: 'success' },
        onError: ({ context }) => {
          if (context.attempts >= 4) return { target: 'deadLetter' };
          return {
            target: 'waitingToRetry',
            context: { attempts: context.attempts + 1 }
          };
        }
      }
    },
    waitingToRetry: { after: { backoff: { target: 'loading' } } },
    success: { type: 'final' },
    deadLetter: {}
  }
});
```

On entry to `waitingToRetry`, the delay reads the updated attempt count. The four retries wait 2, 4, 8, and 16 seconds. The formula caps a delay at 30 seconds.

## Jitter

Clients that lose a connection together can overload the service if they all retry together. Sample a jitter factor when each workflow starts and keep it in context so replay gives the same delay. Replace the context and delay definitions in the backoff example with these fields.

```ts
schemas: { input: types<{ jitter: number }>() },
context: ({ input }) => ({ attempts: 0, jitter: input.jitter }),
delays: {
  backoff: ({ context }) => {
    const base = Math.min(30_000, 2 ** context.attempts * 1_000);
    return Math.round(base * (0.5 + context.jitter / 2));
  }
}
```

Import `types` from `xstate`. Pass `{ input: { jitter: Math.random() } }` to `createActor` in the application. In a test, pass `jitter: 0.5`. The first retry then waits 1,500 ms.

## Limit attempts

After the last permitted attempt, the machine enters `deadLetter`. Store the last error in context if an operator needs to inspect it. To allow a manual retry, handle `retry` in that state.

```ts
deadLetter: {
  on: { retry: ({ context }) => ({ target: 'loading', context: { ...context, attempts: 0 } }) }
}
```

Reset the attempt counter when the retry is a new decision, such as a person clicking a button, rather than a continuation of the same loop.

> **Warning:** Retries fit transient reads and idempotent jobs. Be careful with payments and other writes: a request that timed out may well have succeeded. Reuse the same idempotency key for every attempt at one logical write so the server can recognize a repeat, and use [durable steps](actor-logic.md) when a resumed workflow must not repeat work it already did.

## Next steps

- [Choose where to put a timeout](timeouts.md).
- [Configure delays and duration strings](delays.md).
- [Cancel work in flight instead of waiting for it](cancellation.md).
- [Test a retry loop without waiting for real time](testing.md).
