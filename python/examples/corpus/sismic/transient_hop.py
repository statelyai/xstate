"""Skip an eventless intermediate state.

Run with python -m examples.corpus.sismic.transient_hop
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "s1",
        "states": {
            "s1": state(on={"goto s2": transition("s2")}),
            "s2": state(always=transition("s3")),
            "s3": state(
                on={
                    "goto s1": transition("s1"),
                    "goto s2": transition("s2"),
                    "goto final": transition("final"),
                }
            ),
            "final": state(type="final"),
        },
    }
)

cases = (
    Case(
        "transient-hop",
        "Skip an eventless intermediate state",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/tests/yaml/simple.yaml#L5-L24",
        "Follow the loop through s2 and then finish. Only stable snapshots appear in the trace.",
        machine,
        [("goto s2", "s3"), ("goto s1", "s1"), ("goto s2", "s3"), ("goto final", "final")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
