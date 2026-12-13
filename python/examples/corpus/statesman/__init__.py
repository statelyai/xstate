"""Statesman

Choose Statesman for a Python object with an enum of states, awaitable event methods and hooks around each transition. Choose XState Python for a data-defined graph, nested or parallel states, or transition calculation that can run without executing effects.

Porting a lifecycle

Statesman 1.0.5 (https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/pyproject.toml#L1-L13) uses Pydantic and declares Python 3.8 through 3.12. Its event decorator (https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/README.md#L124-L140) turns a method into a trigger. The original body becomes an action. Statesman matches callback parameters by signature (https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/README.md#L538-L550). XState handlers receive `(scope, enq)`. Read the payload from `scope.event` and pass arguments to named actions explicitly.

| Statesman | XState Python translation |
| --- | --- |
| An initial transition from `None` | Add an explicit uninitialized state when startup needs an event. |
| An internal transition to the active state | Omit the target. For a self-transition with exit and entry, set `reenter=True`. |
| An asynchronous guard | Invoke work from a pending state and transition on the result. A synchronous handler can decline an event by returning `None` before enqueueing effects. |
| `HistoryMixin` | Keep a transition log in context or subscribe to snapshots. XState history states remember a previous configuration, not a transition log. |
| `SequencingMixin` | Store the remaining events in context and raise one per step. A queue of coroutine objects cannot round-trip through JSON. |

The transition lifecycle (https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/README.md#L173-L191) runs callbacks in a specific order. In the process example, stopping the process triggers termination from the final callback. The port raises an internal event. The caller observes a single stable snapshot after both transitions. Code that needs to observe the intermediate stopping state can deliver termination through the mailbox instead.

Coverage

The cases cover 15 scenarios from the upstream README and test suite. Statesman repeatedly uses process lifecycles to demonstrate different features. For example, abort and active-state reentry share one definition. The source-list example exercises the declared allowed states and does not assume the entire README sequence (https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/README.md#L738-L762) can run without intervening responses.

Three additional traces share a model of Servo’s optimizer test double (https://github.com/opsani/servox/blob/6e3d2223150bd329dccf9555fdc2ab0e2adfac0b/tests/fake.py#L13-L256). They exercise connection state, progress checks, and recovery. They omit the Servo protocol types and network layer.
"""
