"""Traffic signal fault.

Run with python -m examples.corpus.transitions.enum_light
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "RED",
        "on": {"error": transition(".ERROR")},
        "states": {
            "RED": state(on={"proceed": transition("YELLOW")}),
            "YELLOW": state(on={"proceed": transition("GREEN")}),
            "GREEN": {},
            "ERROR": {},
        },
    }
)

cases = (
    Case(
        "enum-light",
        "Traffic signal fault",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/README.md#L459-L478",
        "Enum names identify the states. The root handles a fault from any color.",
        machine,
        [("proceed", "YELLOW"), ("proceed", "GREEN"), ("error", "ERROR")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
