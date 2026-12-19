"""Advance through consecutive deadlines.

Run with python -m examples.corpus.sismic.timer_chain
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import after

machine = Machine(
    {
        "initial": "s1",
        "states": {
            "s1": state(after={3000: transition("s2")}),
            "s2": state(after={2000: transition("s3")}),
            "s3": state(after={2000: transition("s4")}),
            "s4": state(type="final"),
        },
    }
)

cases = (
    Case(
        "timer-chain",
        "Advance through consecutive deadlines",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/tests/yaml/timer.yaml#L5-L24",
        "Replay timer deliveries in milliseconds. In s3 there is no intervening activity, so an entry delay models the idle guard.",
        machine,
        [(after("s1", 3000), "s2"), (after("s2", 2000), "s3"), (after("s3", 2000), "s4")],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
