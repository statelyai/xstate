"""Resume with an alternate initial state.

Run with python -m examples.corpus.automat.alternate
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": {"target": "three", "input": 4},
        "states": {
            "one": state(
                on={"change": transition("two"), "value": transition(context={"result": 1})}
            ),
            "two": state(
                on={
                    "change": transition("three", input=0),
                    "value": transition(context={"result": 2}),
                }
            ),
            "three": state(
                on={"value": lambda s, enq: transition(context={"result": 3 + (s.input or 0)})}
            ),
        },
    }
)

cases = (
    Case(
        "alternate",
        "Resume with an alternate initial state",
        "https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/src/automat/_test/test_type_based.py#L392-L436",
        "Start in three with a supplied value of four, as in the alternate constructor test.",
        machine,
        [("value", "three", {"result": 7})],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
