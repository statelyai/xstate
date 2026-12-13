"""Defer a nested behavior.

Run with python -m examples.corpus.automat.feedback
"""

from xstate import Machine, state, transition

from ..case import Case


def feedback(scope, enq):
    enq.raise_event("behavior2")
    return transition(context={"log": ["start 1", "end 1"]})


machine = Machine(
    {
        "initial": "start",
        "states": {
            "start": state(
                on={
                    "behavior1": feedback,
                    "behavior2": lambda s, enq: transition(
                        context={"log": [*s.context["log"], "2"]}
                    ),
                }
            )
        },
    }
)

cases = (
    Case(
        "feedback",
        "Defer a nested behavior",
        "https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/docs/examples/feedback_debugging.py#L13-L30",
        "A raised event appends its output after the first handler returns.",
        machine,
        [("behavior1", "start", {"log": ["start 1", "end 1", "2"]})],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
