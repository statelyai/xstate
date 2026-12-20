"""Advance four nested regions on different events.

Run with python -m examples.corpus.sismic.nested_parallel
"""

from xstate import Machine, state, transition

from ..case import Case


def region(n):
    second_event = "next" if n % 2 else "click"
    return state(
        initial=f"i{n}",
        states={
            f"i{n}": state(on={"next": transition(f"j{n}")}),
            f"j{n}": state(on={second_event: transition(f"k{n}")}),
            f"k{n}": state(),
        },
    )


def nested(*keys):
    return {"s1": {"p1": {"r1": keys[0], "r2": keys[1]}, "p2": {"r3": keys[2], "r4": keys[3]}}}


machine = Machine(
    {
        "initial": "s1",
        "states": {
            "s1": state(
                type="parallel",
                states={
                    "p1": state(type="parallel", states={"r1": region(1), "r2": region(2)}),
                    "p2": state(type="parallel", states={"r3": region(3), "r4": region(4)}),
                },
            )
        },
    }
)

cases = (
    Case(
        "nested-parallel",
        "Advance four nested regions on different events",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/tests/yaml/nested_parallel.yaml#L6-L90",
        "Follow each region through its first two transitions. Omit later loops and resets.",
        machine,
        [
            ("next", nested("j1", "j2", "j3", "j4")),
            ("next", nested("k1", "j2", "k3", "j4")),
            ("click", nested("k1", "k2", "k3", "k4")),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
