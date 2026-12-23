"""Legal and technical review.

Run with python -m examples.corpus.python_statemachine.legal_review
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL, chain

machine = Machine(
    {
        "initial": "draft",
        "states": {
            "draft": state(on={"submit": transition("review")}),
            "review": state(
                type="parallel",
                states={
                    "legal_track": chain("legal_pending", ("approve_legal", "legal_approved")),
                    "tech_track": chain("tech_pending", ("approve_tech", "tech_approved")),
                },
                on={
                    "reject_legal": transition("rejected"),
                    "reject_tech": transition("rejected"),
                },
                on_done=transition("approved"),
            ),
            "approved": FINAL,
            "rejected": FINAL,
        },
    }
)

cases = (
    Case(
        "legal-review",
        "Legal and technical review",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/tests/examples/sqlite_persistent_model_machine.py#L204-L229",
        "Reject the whole document after one track approves. This port covers the decision and omits SQLite writes.",
        machine,
        [
            ("submit", {"review": {"legal_track": "legal_pending", "tech_track": "tech_pending"}}),
            (
                "approve_legal",
                {"review": {"legal_track": "legal_approved", "tech_track": "tech_pending"}},
            ),
            ("reject_tech", "rejected"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
