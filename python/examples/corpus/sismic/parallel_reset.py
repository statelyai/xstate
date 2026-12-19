"""Reset one region and advance the other.

Run with python -m examples.corpus.sismic.parallel_reset
"""

from xstate import Machine, state, transition

from ..case import Case


def parallel_pair(n):
    return state(
        initial=f"initial{n}",
        states={
            f"initial{n}": state(on={"nextA": transition(f"a{n}")}),
            f"a{n}": state(on={"nextB": transition(f"b{n}")}),
            f"b{n}": state(on={"reset1": transition("initial1" if n == 1 else "c2")}),
            f"c{n}": state(),
        },
    )


machine = Machine(
    {
        "initial": "s1",
        "states": {
            "s1": state(type="parallel", states={"p1": parallel_pair(1), "p2": parallel_pair(2)})
        },
    }
)

cases = (
    Case(
        "parallel-reset",
        "Reset one region and advance the other",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/tests/yaml/parallel.yaml#L7-L56",
        "Port the nextA, nextB and reset1 path. Omit the intentionally conflicting transitions.",
        machine,
        [
            ("nextA", {"s1": {"p1": "a1", "p2": "a2"}}),
            ("nextB", {"s1": {"p1": "b1", "p2": "b2"}}),
            ("reset1", {"s1": {"p1": "initial1", "p2": "c2"}}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
