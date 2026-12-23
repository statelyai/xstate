"""Queue a second transition on entry.

Run with python -m examples.corpus.transitions.queued_entry
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "A",
        "context": {"visited": []},
        "states": {
            "A": state(on={"advance": transition("B")}),
            "B": state(
                entry={
                    "context": {"visited": ["B"]},
                    "actions": [{"type": "@xstate.raise", "event": {"type": "to_C"}}],
                },
                on={"to_C": transition("C")},
            ),
            "C": state(
                entry=lambda scope, enq: {"context": {"visited": [*scope.context["visited"], "C"]}}
            ),
        },
    }
)

cases = (
    Case(
        "queued-entry",
        "Queue a second transition on entry",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/README.md#L688-L739",
        "Entering B queues a move to C. Record both entries in context to check their order in one settled step.",
        machine,
        [("advance", "C", {"visited": ["B", "C"]})],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
