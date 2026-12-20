"""Restore two interrupted parallel processes.

Run with python -m examples.corpus.sismic.deep_history
"""

from xstate import Machine, state, transition

from ..case import Case


def process(n):
    advance = f"next{n}"
    return state(
        initial=f"s{n}1",
        states={
            f"s{n}1": state(on={advance: transition(f"s{n}2")}),
            f"s{n}2": state(on={advance: transition(f"s{n}3"), f"error{n}": transition("#pause")}),
            f"s{n}3": state(type="final"),
        },
    )


machine = Machine(
    {
        "initial": "active",
        "states": {
            "active": state(
                initial="concurrent_processes",
                on={"pause": transition("pause")},
                states={
                    "concurrent_processes": state(
                        type="parallel", states={"process_1": process(1), "process_2": process(2)}
                    ),
                    "resume": state(type="history", history="deep", target="concurrent_processes"),
                },
            ),
            "pause": state(
                on={"continue": transition("active.resume"), "stop": transition("stop")}
            ),
            "stop": state(type="final"),
        },
    }
)


def processes(first, second):
    return {"active": {"concurrent_processes": {"process_1": first, "process_2": second}}}


cases = (
    Case(
        "deep-history",
        "Restore two interrupted parallel processes",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/tests/yaml/deep_history.yaml#L9-L59",
        "A regional error pauses both processes. Deep history restores their individual progress.",
        machine,
        [
            ("next1", processes("s12", "s21")),
            ("error1", "pause"),
            ("continue", processes("s12", "s21")),
            ("next2", processes("s12", "s22")),
            ("pause", "pause"),
            ("stop", "stop"),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
