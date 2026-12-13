"""Run a command and chain termination after stop.

Run with python -m examples.corpus.statesman.process
"""

from xstate import Machine, state, transition

from ..case import Case


def start(scope, enq):
    return transition(
        "starting", context={"command": scope.event["command"], "pid": 31337, "logs": []}
    )


def stop(scope, enq):
    enq.raise_event("terminate")
    return transition("stopping", context={"logs": [*scope.context["logs"], "stopping"]})


machine = Machine(
    {
        "initial": "uninitialized",
        "states": {
            "uninitialized": state(on={"start": start}),
            "starting": state(on={"run": transition("running", context={"logs": ["running"]})}),
            "running": state(on={"stop": stop}),
            "stopping": state(
                on={
                    "terminate": lambda s, enq: transition(
                        "stopped",
                        context={
                            "logs": [*s.context["logs"], "terminated"],
                            "command": None,
                            "pid": None,
                        },
                    )
                }
            ),
            "stopped": state(),
        },
    }
)


cases = (
    Case(
        "process",
        "Run a command and chain termination after stop",
        "https://github.com/opsani/statesman/blob/e898d36eeb5c67a71ee2614c54a2482fd9178f6c/README.md#L46-L112",
        "Represent the initial null state explicitly. Raise terminate in the same step and retain abbreviated log entries.",
        machine,
        [
            (
                {"type": "start", "command": "ls -al"},
                "starting",
                {"pid": 31337, "command": "ls -al"},
            ),
            ("run", "running", {"logs": ["running"]}),
            (
                "stop",
                "stopped",
                {"command": None, "pid": None, "logs": ["running", "stopping", "terminated"]},
            ),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
