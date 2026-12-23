"""Campaign production.

Run with python -m examples.corpus.python_statemachine.campaign
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL

machine = Machine(
    {
        "initial": "DRAFT",
        "states": {
            "DRAFT": state(
                on={
                    "add_job": transition("DRAFT", reenter=True),
                    "produce": transition("PRODUCING"),
                }
            ),
            "PRODUCING": state(
                on={
                    "add_job": transition("PRODUCING", reenter=True),
                    "deliver": transition("CLOSED"),
                }
            ),
            "CLOSED": FINAL,
        },
    }
)

cases = (
    Case(
        "campaign",
        "Campaign production",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/tests/examples/enum_campaign_machine.py#L17-L34",
        "Use enum member names as state keys. Adding a job reenters the current production stage.",
        machine,
        [
            ("add_job", "DRAFT"),
            ("produce", "PRODUCING"),
            ("add_job", "PRODUCING"),
            ("deliver", "CLOSED"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
