---
title: Model application behavior
description: Turn requirements into states, events and transitions.
---

Model the behavior before writing implementation code.

## List the events

Write down the things that can happen: submit, succeed, fail, retry and cancel.

## Identify meaningful states

Ask what changes how the system responds to an event. A form may be `editing`, `submitting`, `succeeded` or `failed`.

If a flag such as `isLoading` determines which events are allowed, model `loading` as a state.

## Connect states with events

```ts stately="Form submission"
import { createMachine } from 'xstate';

const formMachine = createMachine({
  initial: 'editing',
  states: {
    editing: { on: { submit: { target: 'submitting' } } },
    submitting: {
      on: {
        resolved: { target: 'succeeded' },
        rejected: { target: 'failed' },
        cancel: { target: 'editing' }
      }
    },
    failed: { on: { retry: { target: 'submitting' } } },
    succeeded: { type: 'final' }
  }
});
```

Here the caller reports the request outcome with `resolved` or `rejected`. The model accepts either event while a submission is pending. If requests can overlap, have the caller discard results from canceled requests or include a request ID and check it before handling the result. If the machine owns the request, [invoke it from the submitting state](invoke.md) and handle its completion and failure there.

## Check the model

Walk through the same model with different event sequences.

| Start | Events in order | Expected result |
| --- | --- | --- |
| `editing` | `submit`, `rejected`, `retry`, `resolved` | The actor completes in `succeeded`. |
| `editing` | `submit`, `cancel`, `resolved` | The form stays in `editing`. It ignores the late result. |
| `editing` | `retry` | The form stays in `editing`. Only a failed submission accepts `retry`. |

Include an event that should be ignored and a way out of every state that waits for a result. Use these sequences as [test cases](testing.md).

Implement the smallest useful model first. Add hierarchy and actors when the model needs those boundaries.

## Examples

For a support ticket, start with `open`, `waitingForCustomer`, `resolved` and `closed`. Events such as `requestInfo`, `reply`, `resolve` and `reopen` show which status changes are allowed.

For an order, start with `draft`, `submitted`, `paid`, `shipped` and `canceled`. Treat payment and shipping as child actors when they need separate retries, timeouts or persistence.

If two parts can change independently, consider parallel states. If one part has its own lifecycle, consider an actor.
