"""Wait for another machine to boot.

Run with python -m examples.corpus.transitions.boot_dependency
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "off",
        "context": {"ready": False, "boots": 0},
        "on": {
            "boot": lambda scope, enq: (
                transition(".started", reenter=True) if scope.context["ready"] else None
            )
        },
        "states": {
            "off": state(on={"Machine1Started": transition("started", context={"ready": True})}),
            "started": state(
                entry=lambda scope, enq: {"context": {"boots": scope.context["boots"] + 1}}
            ),
        },
    }
)

cases = (
    Case(
        "boot-dependency",
        "Wait for another machine to boot",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/examples/Frequently%20asked%20questions.ipynb#L727-L785",
        "Replay the second machine's inbox. A notification from the first sets ready and enables subsequent reboots.",
        machine,
        [
            ("boot", "off", {"ready": False}),
            ("Machine1Started", "started", {"ready": True, "boots": 1}),
            ("boot", "started", {"boots": 2}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
