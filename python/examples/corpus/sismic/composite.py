"""Handle clicks at different depths.

Run with python -m examples.corpus.sismic.composite
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "s1",
        "states": {
            "s1": state(
                initial="s1a",
                on={"close": transition("s2")},
                states={
                    "s1a": state(on={"click": transition("s1b")}),
                    "s1b": state(
                        initial="s1b1",
                        on={"click": transition("s1a")},
                        states={
                            "s1b1": state(on={"validate": transition("s1b2")}),
                            "s1b2": state(type="final"),
                        },
                    ),
                },
            ),
            "s2": state(type="final"),
        },
    }
)

cases = (
    Case(
        "composite",
        "Handle clicks at different depths",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/tests/yaml/composite.yaml#L5-L30",
        "A nested final state leaves its parent available for click and close.",
        machine,
        [
            ("click", {"s1": {"s1b": "s1b1"}}),
            ("validate", {"s1": {"s1b": "s1b2"}}),
            ("click", {"s1": "s1a"}),
            ("close", "s2"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
