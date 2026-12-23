"""Document revisions.

Run with python -m examples.corpus.python_statemachine.document
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import FINAL

machine = Machine(
    {
        "initial": "editing",
        "states": {
            "editing": state(
                initial="draft",
                states={
                    "draft": state(on={"submit": transition("review")}),
                    "review": state(on={"revise": transition("draft")}),
                },
                on={"approve": transition("published")},
            ),
            "published": FINAL,
        },
    }
)

cases = (
    Case(
        "document",
        "Document revisions",
        "https://github.com/fgmacedo/python-statemachine/blob/ec5d8173f740b37941818df13727db9d64ef498d/README.md#L155-L175",
        "Handle revisions in the editing substates and approval at their common parent.",
        machine,
        [
            ("submit", {"editing": "review"}),
            ("revise", {"editing": "draft"}),
            ("submit", {"editing": "review"}),
            ("approve", "published"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
