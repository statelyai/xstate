---
title: Transition functions and graph analysis
description: Keep typed decisions together while making possible destinations visible.
---

Transition functions keep a decision, its context updates and its effects together. States and their hierarchy remain declarative. You can still use a transition object such as `{ target: 'loading' }`, including `context`, `input` and `reenter`. Conditions and effects move from the v5 `guard` and `actions` properties into the function.

## Narrow an event payload

Use an `if` statement to narrow an event before reading a field specific to one branch. In the payment example, only card payments have a token. Both payment methods increment the submission count and enqueue the same log message.

Check any condition that can refuse the event before calling `enq`. Once selected, the actor runs the queued effects after resolving the next snapshot.

```ts
import { createActor, createMachine, types } from 'xstate';

type Payment =
  | { method: 'card'; token: string }
  | { method: 'cash' };

const machine = createMachine({
  schemas: {
    context: types<{ submissions: number }>(),
    events: { submit: types<Payment>() }
  },
  context: { submissions: 0 },
  initial: 'editing',
  states: {
    editing: {
      on: {
        submit: ({ context, event }, enq) => {
          const nextContext = { submissions: context.submissions + 1 };
          enq(() => console.log('Submission received'));

          if (event.method === 'card') {
            const token = event.token; // event is narrowed to a card payment
            enq(() => console.log('Charge card', token));
            return { target: 'charging', context: nextContext };
          }

          return { target: 'paid', context: nextContext };
        }
      }
    },
    charging: {},
    paid: {}
  }
});

const actor = createActor(machine).start();
actor.send({ type: 'submit', method: 'card', token: 'payment-token' });
actor.getSnapshot().value; // 'charging'
```

Both branches return literal target names. This lets a reader see the possible destinations without running the machine. Transition calculations must still be deterministic. Put I/O inside the function passed to `enq`.

## Graph checks

| Check | What it establishes |
| --- | --- |
| Target validity | TypeScript can check literal targets on transition objects. A target returned by a `to` callback can escape this check. Exercise that branch in a test. |
| Graph coverage | An analyzer can list the destinations of static objects and branches it recognizes. Computed targets or unresolved helpers can prevent complete extraction. |
| Reachability | An event sequence reaches a state only if its conditions pass for the supplied input and payloads. An extracted edge alone cannot establish reachability. |

In the example, source analysis can identify `editing → charging` and `editing → paid` without proving which event values will occur. A conservative graph may include edges that are never taken; it must not silently omit possible edges if it claims complete coverage.

The runtime `toDirectedGraph(...)` API does not inspect transition function bodies, so it omits their edges. Its `analysis.transitionTargetsComplete` field is `false` when a transition function appears in the inspected subtree. `analysis.diagnostics` identifies each opaque transition by state ID, event descriptor and transition ID, without executing it. The analysis is also included in JSON graph exports. Static eventless transitions are included in the graph.

Literal targets inside a function are available only to source-analysis tooling that explicitly supports that syntax. A `true` completeness flag means the represented event and eventless transition destinations are statically known; it does not prove guard reachability or describe invoked actors' own graphs.

## Proposed strict graph extraction

XState does not currently provide a strict graph extraction option or lint command. TypeScript's `strict` setting controls type checking. See the [FAQ](faq.md#does-stately-studio-or-the-vs-code-extension-support-v6) for visual tooling support.

A strict analyzer would accept supported forms only when it can establish all possible destinations. Otherwise it would fail linting or CI. For example, replacing the explicit returns above with `return { target: chooseDestination(event), context: nextContext }` would fail if the analyzer could not establish the helper's complete destination set:

```text
Cannot establish all possible destinations for "submit".
Target comes from an unresolved function: chooseDestination(event).
```

An analyzer could accept a helper if it can resolve the implementation or establish a finite set of targets. To make the targets visible in source, put the condition in the helper and return the target literals in the transition.

The proposal would require tools to document which forms they support and flag any explicit opt-out as incomplete. The default policy is undecided.

For current tools, check the graph diagnostics before treating the extracted edges as complete.
