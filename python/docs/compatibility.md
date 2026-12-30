# Compatibility with XState 6.0.0-beta.16

[The comparison test](../tests/test_reference.py) runs the machines in [`conformance/reference`](../../conformance/README.md), which every implementation of XState runs. It sends the same event sequences that were recorded from the published JavaScript package and compares state value, context, status, output, and tags after initialization and each event. It also saves and restores the Python snapshot after each step.

The cases cover flat and parallel states, wildcard events, eventless transitions, deep history, final output, state guards, assignments, raised events, escaped state keys, choice, rejection, and reentry. They cover the supplied events through four steps. They do not establish full parity.

| Area | Python behavior |
| --- | --- |
| Statecharts | Compound and parallel states, choice, fork and join, shallow and deep history, multiple targets, routes, reentry, state input, final output, context patches, tags, and rejection reasons. |
| Event checks | `snapshot.check(event)` reports accepted, partial, rejected, or unhandled. `can` accepts the first two. Both can run transition functions. |
| Validation | Use `Machine(..., validate=fn)`. The function receives a kind and a value and raises on failure. Kinds are input, event, context, and output. JSON schemas are metadata. |
| Definitions | The importer accepts data-only MachineJSON with named Python implementations. It requires transition objects, rejects executable expressions, and does not import TypeScript, arbitrary closures, or embedded actor implementations. |
| Actors | Machine children, sync functions, coroutines, async event streams, callback logic, subscriptions, timers, emitted events, and registry lookups. Observable logic creators, remote actor handles, and the JavaScript inspection protocol are unavailable. |
| Persistence | Python checkpoints carry machine identity, history, state input, and output. Actor checkpoints add timers and children. They use a Python-specific format. Register dynamically spawned children by name before saving. |
| System simulation | Machine children and timers run in virtual time. External operations appear in an effect list. The simulator does not implement the full beta registry, listener, remote execution, or system snapshot serialization APIs. |
| Durable execution | The host journals operations, delivers events, persists children, and implements retry policy. See [host responsibilities](durable.md). Ray and Pykka expose checkpoints. Temporal can replay workflow history. |
| Tooling | Python provides bounded path exploration. The JavaScript CLI, schema generators, framework packages, and SCXML conversion are outside this package. |

## Python API decisions

The [transitions typing guide](https://github.com/pytransitions/transitions#typing-support) describes the static analysis cost of adding methods to models at runtime. Python XState exposes fixed methods and typed keyword builders. Use dataclasses with `on(EventClass, handler)` for checked payloads or dictionaries for dynamic definitions. Type checkers cannot infer allowed targets or event fields from imported JSON.

[python-statemachine](https://python-statemachine.readthedocs.io/en/latest/) supports declarative definitions and asynchronous callbacks. Its [time event discussion](https://github.com/fgmacedo/python-statemachine/issues/703) describes the problem of blocking the processing thread during a delay. XState separates transition calculation from timer scheduling. The same definition works with a simulated clock in a test and an asyncio loop in production.

[Ray actors](https://docs.ray.io/en/latest/core/actors/index.html) and [Pykka](https://pykka.readthedocs.io/stable/) provide existing message delivery APIs. The adapters keep those APIs and return dictionaries that callers can store. [Temporal signals](https://docs.temporal.io/develop/python/workflows/message-passing) supply events to the durable loop.

These decisions reflect published documentation and developer reports. No user study or comparative performance benchmark has been conducted.
