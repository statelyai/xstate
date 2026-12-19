"""Reentry and internal changes.

Run with python -m examples.corpus.transitions.touch
"""

from xstate import Machine, state, transition

from ..case import Case


def change_shape(scope, enq):
    return {"context": {"changes": scope.context["changes"] + 1}}


machine = Machine(
    {
        "initial": "liquid",
        "context": {"entries": 0, "changes": 0},
        "states": {
            name: state(
                entry=lambda scope, enq: {"context": {"entries": scope.context["entries"] + 1}},
                on={
                    "touch": {
                        "target": name,
                        "reenter": True,
                        "context": lambda scope: {"changes": scope.context["changes"] + 1},
                    },
                    **({"internal": change_shape} if name != "plasma" else {}),
                },
            )
            for name in ("liquid", "gas", "plasma")
        },
        "on": {"to_gas": transition(".gas"), "to_plasma": transition(".plasma")},
    }
)

cases = (
    Case(
        "touch",
        "Reentry and internal changes",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/README.md#L626-L645",
        "Count changes of shape on both events. An entry counter distinguishes a reflexive touch from an internal update.",
        machine,
        [
            ("internal", "liquid", {"entries": 1, "changes": 1}),
            ("touch", "liquid", {"entries": 2, "changes": 2}),
            ("to_gas", "gas", {"entries": 3}),
            ("internal", "gas", {"entries": 3, "changes": 3}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
