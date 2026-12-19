"""Pass different payloads at each stage.

Run with python -m examples.corpus.statesman.process_arguments
"""

from xstate import Machine, state

from ..case import Case
from ._helpers import record_fields

machine = Machine(
    {
        "initial": "stopped",
        "states": {
            "stopped": state(on={"start": record_fields("starting", "process_name")}),
            "starting": state(on={"run": record_fields("running", "uid", "gid")}),
            "running": state(on={"stop": record_fields("stopping", "args", "all", "this")}),
            "stopping": state(),
        },
    }
)

cases = (
    Case(
        "process-arguments",
        "Pass different payloads at each stage",
        "https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/README.md#L538-L581",
        "Make the arguments visible in context. Replace signature matching with explicit reads of the event payload.",
        machine,
        [
            ({"type": "start", "process_name": "servox"}, "starting", {"process_name": "servox"}),
            ({"type": "run", "uid": 0, "gid": 31337}, "running", {"uid": 0, "gid": 31337}),
            (
                {"type": "stop", "args": ["one", "two"], "all": True, "this": "That"},
                "stopping",
                {"all": True, "args": ["one", "two"], "this": "That"},
            ),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
