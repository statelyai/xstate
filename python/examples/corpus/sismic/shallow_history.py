"""Resume a paused three-state loop.

Run with python -m examples.corpus.sismic.shallow_history
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "loop",
        "states": {
            "loop": state(
                initial="resume",
                on={"pause": transition("pause")},
                states={
                    "resume": state(type="history", target="s1"),
                    "s1": state(on={"next": transition("s2")}),
                    "s2": state(on={"next": transition("s3")}),
                    "s3": state(on={"next": transition("s1")}),
                },
            ),
            "pause": state(on={"continue": transition("loop.resume"), "stop": transition("stop")}),
            "stop": state(type="final"),
        },
    }
)

cases = (
    Case(
        "shallow-history",
        "Resume a paused three-state loop",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/tests/yaml/history.yaml#L9-L40",
        "Use an explicit history fallback for the first visit.",
        machine,
        [
            ("next", {"loop": "s2"}),
            ("pause", "pause"),
            ("continue", {"loop": "s2"}),
            ("next", {"loop": "s3"}),
            ("next", {"loop": "s1"}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
