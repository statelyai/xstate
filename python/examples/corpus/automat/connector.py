"""Send while disconnected.

Run with python -m examples.corpus.automat.connector
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "disconnected",
        "states": {
            "disconnected": state(on={"sendMessage": transition(context={"sent": False})}),
            "connector": state(on={"sendMessage": transition(context={"sent": True})}),
        },
    }
)

cases = (
    Case(
        "connector",
        "Send while disconnected",
        "https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/docs/examples/dont_get_state.py#L23-L41",
        "The source starts disconnected and has no connect input. Capture the two output policies in context.",
        machine,
        [("sendMessage", "disconnected", {"sent": False})],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
