"""Cross-region coordination.

Run with python -m examples.corpus.python_statemachine.fellowship
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL, chain, in_state


def fellowship(frodo, sam):
    return {"quest": {"frodo_path": frodo, "sam_path": sam}}


machine = Machine(
    {
        "initial": "quest",
        "states": {
            "quest": state(
                type="parallel",
                states={
                    "frodo_path": chain(
                        "shire_f",
                        ("frodo_to_rivendell", "rivendell_f"),
                        ("frodo_to_mordor", "mordor_f"),
                    ),
                    "sam_path": state(
                        initial="shire_s",
                        states={
                            "shire_s": state(on={"sam_to_rivendell": transition("rivendell_s")}),
                            "rivendell_s": state(
                                on={
                                    "sam_to_mordor": transition(
                                        "mordor_s",
                                        guard=in_state("quest.frodo_path.mordor_f"),
                                    )
                                }
                            ),
                            "mordor_s": state(on={"sam_to_mount_doom": transition("mount_doom_s")}),
                            "mount_doom_s": FINAL,
                        },
                    ),
                },
                on_done=transition("victory"),
            ),
            "victory": FINAL,
        },
    }
)

cases = (
    Case(
        "fellowship",
        "Cross-region coordination",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/tests/examples/statechart_in_condition_machine.py#L18-L48",
        "Sam cannot follow Frodo to Mordor until Frodo arrives. A state membership guard reads the other active region.",
        machine,
        [
            ("frodo_to_rivendell", fellowship("rivendell_f", "shire_s")),
            ("sam_to_rivendell", fellowship("rivendell_f", "rivendell_s")),
            ("sam_to_mordor", fellowship("rivendell_f", "rivendell_s")),
            ("frodo_to_mordor", fellowship("mordor_f", "rivendell_s")),
            ("sam_to_mordor", fellowship("mordor_f", "mordor_s")),
            ("sam_to_mount_doom", "victory"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
