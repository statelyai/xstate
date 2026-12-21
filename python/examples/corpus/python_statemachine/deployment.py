"""Build and test join.

Run with python -m examples.corpus.python_statemachine.deployment
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL, chain

machine = Machine(
    {
        "initial": "deploy",
        "states": {
            "deploy": state(
                type="parallel",
                states={
                    "build": chain("compiling", ("finish_build", "compiled")),
                    "tests": chain("running", ("finish_tests", "passed")),
                },
                on_done=transition("released"),
            ),
            "released": FINAL,
        },
    }
)

cases = (
    Case(
        "deployment",
        "Build and test join",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/README.md#L189-L212",
        "The build can finish first. Release starts only after both parallel regions finish.",
        machine,
        [
            ("finish_build", {"deploy": {"build": "compiled", "tests": "running"}}),
            ("finish_tests", "released"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
