"""Reset the counter on each start.

Run with python -m examples.corpus.automat.counter
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "initial",
        "states": {
            "initial": state(on={"start": transition("counting")}),
            "counting": state(
                entry={"context": {"count": 0}},
                on={
                    "increment": lambda s, enq: transition(
                        context={"count": s.context["count"] + 1}
                    ),
                    "stop": lambda s, enq: transition(
                        "initial", context={"last": s.context["count"]}
                    ),
                },
            ),
        },
    }
)

cases = (
    Case(
        "counter",
        "Reset the counter on each start",
        "https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/src/automat/_test/test_type_based.py#L114-L138",
        "Store the count on entry and snapshot the return value on stop.",
        machine,
        [
            ("start", "counting"),
            ("increment", "counting"),
            ("increment", "counting"),
            ("stop", "initial", {"last": 2}),
            ("start", "counting"),
            ("increment", "counting"),
            ("stop", "initial", {"last": 1}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
