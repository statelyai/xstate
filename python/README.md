# XState for Python

[![PyPI version](https://img.shields.io/pypi/v/xstate.svg)](https://pypi.org/project/xstate/)

Define a statechart in Python or load an XState v6 JSON definition. Replay events in a test, run a local actor, or connect a workflow host.

XState for Python targets JavaScript `xstate@6.0.0-beta.16` and runs the [tests shared by every implementation](https://github.com/statelyai/xstate/tree/next/conformance). The Python API has changed since 0.0.1. See [compatibility and limits](https://github.com/statelyai/xstate-python/blob/v1.0.0/docs/compatibility.md) before migrating.

## Install

Use Python 3.11 or later.

```sh
python -m pip install xstate
```

Or use uv in your project.

```sh
uv add xstate
```

### Upgrade an existing installation

To upgrade from `xstate` 0.0.1, run `python -m pip install --upgrade xstate` or `uv add "xstate>=1"`.

If you installed the `statelyai-xstate` beta, remove it first. Both distributions provide the `xstate` module. With pip, reinstall `xstate` to restore any shared files.

```sh
python -m pip uninstall statelyai-xstate
python -m pip install --force-reinstall xstate
```

In a uv project, replace the beta dependency and reinstall the module.

```sh
uv remove statelyai-xstate
uv add xstate --reinstall-package xstate
```

## Typed machines

Read the [agent guide](https://github.com/statelyai/xstate-python/blob/v1.0.0/xstate/agents.md) and [complete checkout example](https://github.com/statelyai/xstate-python/blob/v1.0.0/xstate/checkout.py).
The installed package includes both files.

```sh
python -m xstate.docs
python -m xstate.docs --example
python -m xstate.checkout
```

```python
from xstate import Actor
from xstate.checkout import Purchase, machine

with Actor(machine) as actor:
    actor.send(Purchase(price=3))
    assert actor.snapshot.context.balance == 7
```

Use `Machine[Account, Purchase | Cancel]` and `on(Purchase, purchase)` to check
event payloads and handler arguments. For runtime validation, install
`xstate[validation]` and pass `pydantic=True` with the record types.

## Define a machine with dictionaries

Transition, entry, and exit handlers take two positional arguments. The first is a `Scope` dataclass with `context`, `event`, `input`, and `output`. The second queues effects. Parameter names are up to you.

```python
from xstate import Actor, Enqueue, Machine, Scope, Transition, state, transition

charges = []


def can_afford(balance: int, price: int) -> bool:
    return 0 < price <= balance


def charge(*, amount: int) -> None:
    charges.append(amount)


def purchase(scope: Scope, enq: Enqueue) -> Transition | None:
    price = scope.event["price"]
    if not can_afford(scope.context["balance"], price):
        return None
    enq(charge, amount=price)
    return transition("purchased")


order = Machine(
    {
        "context": {"balance": 10},
        "initial": "cart",
        "states": {
            "cart": state(on={"buy": purchase}),
            "purchased": state(type="final"),
        },
    }
)

with Actor(order) as actor:
    assert not actor.snapshot.can({"type": "buy", "price": 11})
    assert actor.snapshot.can({"type": "buy", "price": 3})
    assert charges == []
    actor.send({"type": "buy", "price": 3})
    assert charges == [3]
```

Return `None` before enqueueing anything to let a parent handle the event. Queueing an effect alone accepts it. Return `transition(context={"balance": 7})` to update a top-level field without leaving the state. For work that can fail or needs a result, use an invocation with `onDone` and `onError`.

The context manager starts the actor and stops it on exit. Use `actor.subscribe(fn)` for snapshots and `actor.on("receipt", fn)` for emitted events. Each returns a subscription with `unsubscribe()`. Use `actor.select(lambda s: s.value).subscribe(fn)` to receive only changes to the state value. An invoked async generator can yield events to the parent until it completes or its state exits.

## Import XState JSON

Pass the output of JavaScript's `machineToJSON` as a dictionary, JSON string, bytes, or `pathlib.Path`. The JSON form uses XState's field names, including `onDone` and `onError`.

```python
from pathlib import Path
from xstate import Machine

order = Machine.from_json(Path("examples/order.json").read_bytes())
pending, effects = order.initial()
packing, effects = order.transition(pending, "pay")
assert pending.matches("pending")
assert packing.matches("packing")
assert order.run(["pay", "ship"]).output == {"shipped": True}
```

Pass implementations as `actions=`, `guards=`, `actors=`, or `delays=` dictionaries. Named actions and guards receive only arguments you supply. Invoked functions take one input.

| JSON field | Python call |
| --- | --- |
| No arguments | `fn()` |
| `"params": {"amount": 3}` | `fn(amount=3)` |
| `"params": [3, 5]` | `fn(3, 5)` |
| `"params": 3` | `fn(3)` |
| `"args": [3], "kwargs": {"currency": "USD"}` | `fn(3, currency="USD")` |

The `args` and `kwargs` fields are a Python extension. Use them to mix argument styles or pass a dictionary as one positional argument. Omit `params` when you use them.

Replace JavaScript expressions with named sources before import. The loader rejects `@code` and `@expr` and reports the field path. Use `machine.to_json()` for data-only definitions.

## Run effects

Keep transition functions deterministic. Treat the configuration, event, and snapshot data as read-only. The pure methods return effects for inspection. An actor executes them after the transition settles.

```python
from xstate import Actor, Machine, SimulatedClock, emit, state, transition

reminder = Machine(
    {
        "initial": "waiting",
        "states": {
            "waiting": state(after={1000: transition("sent", effects=[emit("remind")])}),
            "sent": state(type="final"),
        },
    }
)

clock = SimulatedClock()
received = []
with Actor(reminder, clock=clock) as actor:
    actor.on("remind", received.append)
    clock.advance(1000)
    assert received == [{"type": "remind"}]
```

Inside a handler, use `enq.raise_event` for internal events in the same step. Use `enq.send` for mailbox delivery and `enq.schedule` with `enq.cancel` for named timers. Delays use milliseconds. An invocation stops when its state exits. A child created with `spawn` runs until completion, explicit `stop`, or parent shutdown.

Start async invocations inside a running asyncio loop. Await `actor.result(timeout=5)` for final output or `actor.wait_for(predicate, timeout=5)` for a snapshot. These wait timeouts use seconds. See [the async download example](https://github.com/statelyai/xstate-python/blob/v1.0.0/examples/download.py) and [callback cleanup tests](https://github.com/statelyai/xstate-python/blob/v1.0.0/tests/test_actor.py).

## Save and resume

Use `machine.restore(snapshot.to_dict())` to resume pure calculations. For running actors, include children and timers.

```python
import json
from xstate import Actor, Machine

review = Machine({"id": "review", "version": "1", "on": {"edit": {"context": {"dirty": True}}}})
with Actor(review) as actor:
    actor.send("edit")
    saved = json.dumps(actor.get_persisted_snapshot())

with Actor.restore(review, json.loads(saved)) as resumed:
    assert resumed.snapshot.context["dirty"]
```

Use JSON-compatible values and assign a machine ID and version. Change the version when checkpoints require migration. Pending function calls restart on restore. Use idempotent handlers or [a durable host](https://github.com/statelyai/xstate-python/blob/v1.0.0/docs/durable.md) for external work.

[Recover a lost reply](https://github.com/statelyai/xstate/blob/next/python/examples/lost_reply.py) shows how to use `machine.provide()` to check a saved invoice job by ID when a restored actor would otherwise submit it again. The example uses an optional local SQLite worker.

Restore timers with a clock that uses the same timebase as the clock that created the checkpoint. Timer deadlines are absolute clock values, so changing epochs can make restored timers fire early or late.

## Test behavior

- [Explore shortest paths](https://github.com/statelyai/xstate-python/blob/v1.0.0/examples/order.py) with explicit event examples. The search raises if it exceeds its snapshot limit.
- [Branch a system](https://github.com/statelyai/xstate-python/blob/v1.0.0/tests/test_system.py) with `System.initial(machine)`. Call `system.send(event)` or `system.advance(milliseconds)` to return a new system and its external effects.
- [Run the beta comparison](https://github.com/statelyai/xstate-python/blob/v1.0.0/CONTRIBUTING.md) to compare Python snapshots with JavaScript.
- [Run Ray, Pykka, or Temporal](https://github.com/statelyai/xstate-python/blob/v1.0.0/docs/durable.md) with the corresponding optional dependency.

## Compare Python libraries

[Compare eight libraries](https://github.com/statelyai/xstate-python/blob/v1.0.0/examples/corpus/__init__.py) or [browse 162 machines and 165 scenarios](https://github.com/statelyai/xstate-python/tree/v1.0.0/examples/corpus). Each machine has its own Python module. Run `python -m examples.corpus wild/twisted` from the repository root to trace a reconnect during shutdown.
