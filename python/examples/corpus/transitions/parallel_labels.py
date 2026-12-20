"""Parallel label sequences.

Run with python -m examples.corpus.transitions.parallel_labels
"""

from xstate import Machine, state, transition

from ..case import Case


def labels(first, second, third):
    return state(
        initial=first,
        states={
            first: state(on={"inc": transition(second)}),
            second: state(on={"inc": transition(third)}),
            third: {},
        },
    )


machine = Machine(
    {
        "initial": "preparing",
        "states": {
            "preparing": state(on={"inc": transition("style")}),
            "style": state(
                type="parallel",
                states={
                    "numbers": labels("one", "two", "three"),
                    "greek": labels("alpha", "beta", "gamma"),
                },
                on={"inc": transition("preparing")},
            ),
        },
    }
)

cases = (
    Case(
        "parallel-labels",
        "Parallel label sequences",
        "https://github.com/pytransitions/transitions-gui/blob/8cbb247d30ae0e8858eaaa3a91cb149922912860/examples/parallel.py#L14-L36",
        "In the official GUI example, both children handle inc until they exhaust their sequences. The parent handles the next inc.",
        machine,
        [
            ("inc", {"style": {"numbers": "one", "greek": "alpha"}}),
            ("inc", {"style": {"numbers": "two", "greek": "beta"}}),
            ("inc", {"style": {"numbers": "three", "greek": "gamma"}}),
            ("inc", "preparing"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
