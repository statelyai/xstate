"""python-statemachine

Choose python-statemachine (https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/README.md#L21-L58) when states, transitions and callbacks belong on a Python class. Its `StateChart` supports compound states and parallel regions (https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/README.md#L151-L214). Those features alone provide little reason to migrate. XState is a fit when one definition needs both side-effect-free replay and execution by an actor or a durable host.

Porting decisions

- Data formats. The upstream loader accepts native JSON, YAML and SCXML (https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/docs/io/index.md#L1-L18). Its JSON schema differs from XState MachineJSON. Rewrite edges, guard references and callback bindings before importing. XState Python currently has no SCXML loader.
- Transition checks. Upstream guards skip a branch and validators raise exceptions (https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/docs/guards.md#L11-L36). The account example returns a rejection reason for an empty token. Call `snapshot.check(event)` to read it. Returning `None` would allow a parent to handle the event.
- Callbacks. Upstream has separate preparation, transition and entry phases (https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/docs/actions.md#L16-L55) and automatic async engine selection (https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/README.md#L314-L343). XState transition handlers run synchronously. Pass effect arguments explicitly through `enq` and invoke a coroutine for work whose result affects control flow.
- Persistence. The upstream SQLite example (https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/tests/examples/sqlite_persistent_model_machine.py#L154-L229) stores model state in a database. The legal review port checks both regions and their rejection path. Applications must choose when and where to save XState checkpoints.

Runnable ports include weighted selection, history, cross-region guards and eventless completion. The weighted example takes a draw as input so that replay can test both interval boundaries deterministically.
"""
