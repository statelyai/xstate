"""Finish parallel regions independently.

Run with python -m examples.corpus.sismic.parallel_final
"""

from xstate import Machine, state, transition

from ..case import Case


def final_region(n):
    return state(
        initial=f"p{n}a",
        states={
            f"p{n}a": state(on={f"p{n}-final": transition(f"p{n}-final")}),
            f"p{n}-final": state(type="final"),
        },
    )


machine = Machine(
    {
        "initial": "a",
        "states": {
            "a": state(on={"parallel": transition("parallel")}),
            "parallel": state(
                type="parallel", states={"p1": final_region(1), "p2": final_region(2)}
            ),
        },
    }
)

cases = (
    Case(
        "parallel-final",
        "Finish parallel regions independently",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/tests/yaml/final.yaml#L6-L44",
        "Focus on the parallel branch. Both leaves can finish while the enclosing compound machine remains active.",
        machine,
        [
            ("parallel", {"parallel": {"p1": "p1a", "p2": "p2a"}}),
            ("p1-final", {"parallel": {"p1": "p1-final", "p2": "p2a"}}),
            ("p2-final", {"parallel": {"p1": "p1-final", "p2": "p2-final"}}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
