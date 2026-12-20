# Run a machine on an actor or workflow host

Use Pykka for a threaded mailbox or Ray for a worker process. These adapters
run a local `Actor` and expose its checkpoint. Your application must save the
checkpoint and recover missed messages after a failure.

Use Temporal when the host should replay the workflow, run activities, and
manage timers. Use `DurableHost` for another workflow engine.

## Pykka

Install the `pykka` extra. Send events with
[Pykka's message API](https://pykka.readthedocs.io/stable/getting-started/actors/).
Use synchronous handlers in the Pykka thread.

```python
from xstate import Machine
from xstate.adapters.pykka import PykkaMachine

machine = Machine(
    {
        "id": "review",
        "version": "1",
        "initial": "pending",
        "states": {
            "pending": {"on": {"APPROVE": {"target": "approved"}}},
            "approved": {"type": "final"},
        },
    }
)

ref = PykkaMachine.start(machine)
try:
    saved = ref.proxy().checkpoint().get(timeout=5)
finally:
    ref.stop()

ref = PykkaMachine.start(machine, checkpoint=saved)
try:
    assert ref.ask("APPROVE", timeout=5)["status"] == "done"
finally:
    ref.stop()
```

## Ray

Install the `ray` extra. Make the package and machine dependencies available
on each [Ray worker](https://docs.ray.io/en/latest/ray-core/actors.html).
Use the machine from the Pykka example.

```python
import ray
from xstate.adapters.ray import RayMachine

ray.init()
try:
    ref = RayMachine.remote(machine)
    saved = ray.get(ref.checkpoint.remote())
    ray.get(ref.stop.remote())
    restored = RayMachine.remote(machine, checkpoint=saved)
    assert ray.get(restored.send.remote("APPROVE"))["status"] == "done"
    ray.get(restored.stop.remote())
finally:
    ray.shutdown()
```

## Temporal

Install the `temporal` extra. Create one host per workflow and forward
[signals](https://docs.temporal.io/develop/python/workflows/message-passing)
to its mailbox.

```python
from temporalio import workflow
from xstate.adapters.temporal import TemporalHost
from xstate.durable import Durable


@workflow.defn
class Review:
    def __init__(self):
        self.host = TemporalHost()

    @workflow.signal
    def approve(self) -> None:
        self.host.signal({"type": "APPROVE"})

    @workflow.run
    async def run(self) -> str:
        execution = Durable(machine, self.host)
        await execution.run()
        return execution.snapshot.value
```

Register each named action on the worker with `action_activity`. The adapter
unpacks the positional and keyword arguments from the workflow. For example,
`enq("charge", amount=3)` calls `charge(amount=3)`.

```python
from xstate.adapters.temporal import action_activity


def charge(*, amount: int) -> None:
    print(amount)


activities = [action_activity("charge", charge)]
```

Pass `activities` to the Temporal worker. Register invoked functions as ordinary
activities that receive their input. Existing histories with the previous
action payload format require a compatible worker or a versioned workflow.
The default activity start-to-close timeout is five minutes.
Subclass `TemporalHost.execute` to route external sends or emitted events.
Inline actions and nested machine actors require custom handlers.

Run `XSTATE_TEST_TEMPORAL=1 pytest tests/test_temporal.py` to start the Temporal
test server and replay a history with a signal, activity, and timer.

## Implement a durable host

Implement `DurableHost.execute(operation)` and `wait_for_event(id)`. Call
`await Durable(machine, host).run(input)` for a fresh execution. For checkpoint
recovery, drive the loop explicitly.

```python
async def resume(machine, host, saved, save):
    execution = Durable(machine, host)
    await execution.restore(saved)
    while execution.snapshot.status == "active":
        await execution.step()
        await save(execution.checkpoint())
    return execution.snapshot
```

To create the first checkpoint, call `await execution.start(input)`, then
persist `execution.checkpoint()`. Keep snapshots, event payloads, and inputs
JSON serializable. An actor checkpoint from Pykka or Ray uses a different
format.

- Use a unique execution key and `operation.id` to deduplicate effects.
  A failed turn retains the previous snapshot. A retry can repeat accepted
  operations. Retry the same input. Return the original operation and its
  replies on retry. A receipt for a different effect fails the turn. Journal external events by
  wait ID until you commit the checkpoint with the event receipt.
- Process one turn at a time. Return immediate replies as a list of events.
  `step()` drains captured replies before calling the host's wait method.
  Use `send(event)` to supply one event directly.
- For `action`, run `await operation.execute_action(machine)` in a journaled
  step or dispatch by action name. Keep transition functions deterministic.
  Change the machine version when changing effect order.
- For `schedule`, persist the supplied deadline and deliver the exact
  `operation.effect.data["event"]` on expiry. Key pending timers by execution,
  address, and timer ID. Replace or cancel by that key. Override `now_ms()`
  with a replay-safe clock. Restore preserves deadlines and rejects stale
  firings by occurrence.
- For `spawn`, the host owns child persistence and routing. Return the supplied
  `sessionId` and the child ID as `actorId` on completion, failure, and timeout.
  Restore assumes the host retains accepted children. Deduplicate deliveries
  and validate external events before accepting internal lifecycle messages.
