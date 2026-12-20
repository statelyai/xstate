"""Three parallel fronts.

Run with python -m examples.corpus.python_statemachine.three_fronts
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL, chain


def war(frodo, aragorn, gandalf):
    return {"war": {"frodos_quest": frodo, "aragorns_path": aragorn, "gandalfs_defense": gandalf}}


machine = Machine(
    {
        "initial": "war",
        "states": {
            "war": state(
                type="parallel",
                states={
                    "frodos_quest": chain(
                        "shire", ("journey", "mordor"), ("destroy_ring", "mount_doom")
                    ),
                    "aragorns_path": chain("ranger", ("coronation", "king")),
                    "gandalfs_defense": chain("rohan", ("ride_to_gondor", "gondor")),
                },
                on_done=transition("peace"),
            ),
            "peace": FINAL,
        },
    }
)

cases = (
    Case(
        "three-fronts",
        "Three parallel fronts",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/tests/examples/statechart_parallel_machine.py#L17-L47",
        "Complete three regions independently. Two completed fronts leave the third front active.",
        machine,
        [
            ("coronation", war("shire", "king", "rohan")),
            ("journey", war("mordor", "king", "rohan")),
            ("ride_to_gondor", war("mordor", "king", "gondor")),
            ("destroy_ring", "peace"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
