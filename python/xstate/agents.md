# XState Python authoring guide

Read this guide from the project's Python environment with `python -m xstate.docs`.
Run `python -m xstate.checkout` to exercise the example or print its source with
`python -m xstate.docs --example`.

## Define a machine

- Use frozen dataclasses for context and public events. Use one class per event.
  Define the event union with `Purchase | Cancel`. Reserve the field name `type`
  for the wire format.
- Declare `Machine[Context, Event]` or `Machine[Context, Event, Input, Output]`.
  Pass `context=`, `initial=` and `states=` together. For other root options,
  pass a single configuration dictionary as the first argument.
- Use `state(on=[on(Purchase, purchase), on(Cancel, transition("cancelled"))])`.
  Each `on` checks the handler against its event. A dictionary such as
  `state(on={Purchase: purchase})` also works, but loses this check.
- Use `StrEnum` members for state names or annotate a return type such as
  `Transition[Account, Literal["paid", "declined"]]`. Type checkers cannot
  derive a graph from string keys. Test dynamic targets by taking each branch.
- Use `state(type="final", output=...)` for completion. An output mapper takes
  one scope. Pass `output_type=` for dataclass output restored from JSON.
  Machine input reaches a context factory as `scope.input`. Inside a state,
  `scope.input` holds the input passed to that state.

## Write handlers

A transition, entry or exit handler is synchronous and takes two positional
arguments, `scope` and `enq`. Annotate the transition with
`Scope[Account, Purchase]` and `Enqueue[Event]`. Entry and exit may receive
internal events such as the dictionary for `xstate.init`. Narrow the event
before reading its payload.

Return `None` before queueing anything to decline a transition. A queued effect
accepts the event. Return `transition()` for an accepted no-op. Use
`transition(context=replace(scope.context, balance=7))` to replace a dataclass.
A dictionary context update patches top-level keys.

Keep I/O, randomness and time reads outside handlers. Call a guard as an ordinary
function. Queue an action as `enq(charge, amount=price)`. Actions and guards
receive only the arguments supplied. Use `enq.raise_event(event)` for the
current turn and `enq.send(event)` for the actor mailbox. Use `invoke` for
async work that should stop on state exit. Invoke sources take one input.
Nested invoke dictionaries use `onDone` and `onError`.

## Load data

`Machine.from_json` accepts a dictionary, JSON text, bytes or a `pathlib.Path`.
A string contains JSON text. Use `machine.encode_event(event)` to
send the registered wire name and payload to a remote host. Supply the wire name for each event class and
the context class for decoding. Supply `context_type=` for context factories
as well. The generic parameters alone supply no runtime decoder.

```python
from xstate import Machine
from xstate.checkout import Account, Cancel

order = Machine[Account, Cancel].from_json(
    {
        "context": {"balance": 10},
        "initial": "cart",
        "states": {
            "cart": {"on": {"cancel": {"target": "closed"}}},
            "closed": {"type": "final"},
        },
    },
    context_type=Account,
    events={"cancel": Cancel},
)
assert order.run([Cancel()]).context.balance == 10
```

JSON uses camelCase keys and transition objects. Register named implementations
with `actions=`, `guards=`, `actors=` and `delays=`. Object `params` become
keyword arguments, arrays become positional arguments. Source expressions are
rejected. Python functions cannot round-trip through `to_json()`.

Use JSON-compatible fields. The built-in decoder reconstructs nested dataclasses,
lists, dictionaries and optional fields. It trusts scalar annotations. Install
`statelyai-xstate[validation]` and pass `pydantic=True` to validate registered types
against strict JSON values. Keep untrusted event names out of host control channels.

## Verify the behavior

- `snapshot, effects = machine.initial()` and
  `snapshot, effects = machine.transition(snapshot, event)` calculate effects.
  Check the context, target and effect arguments for accepted and refused events.
  `snapshot.can(event)` runs selection, so handlers must be safe to repeat.
- Use `with Actor(machine) as actor:`, `actor.send(event)` and `actor.snapshot`
  to execute effects. Accept an `ActorRef[Account, Event]` when a function only
  reads a snapshot and sends events. Use `SimulatedClock` for timers. Check cancellation on exit.
- Round-trip `snapshot.to_dict()` through JSON and call `machine.restore(data)`.
  For a running actor, use `actor.get_persisted_snapshot()` and
  `Actor.restore(machine, data).start()` to restore children and timers.
- For durable execution import `Durable` and `DurableHost` from `xstate.durable`.
  Await `runner.start()`, `runner.send(event)` and `runner.restore(checkpoint)`
  on the appropriate execution. Save `runner.checkpoint()` between turns.
  The host journals operations and deduplicates retries. Prefer registered action
  names for remote hosts. Test recovery with the actual host.
