"""Emit a selection from four independent buttons.

Run with python -m examples.corpus.sismic.elevator_buttons
"""

from xstate import Machine, state, transition

from ..case import Case


def button(floor):
    def press(scope, enq):
        enq.emit({"type": "floorSelected", "floor": floor})
        return transition(context={"selected": floor})

    return state(on={f"button_{floor}_pushed": press})


machine = Machine({"type": "parallel", "states": {f"button_{n}": button(n) for n in range(4)}})

panel: dict[str, dict] = {f"button_{n}": {} for n in range(4)}


cases = (
    Case(
        "elevator-buttons",
        "Emit a selection from four independent buttons",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/docs/examples/elevator/elevator_buttons.yaml#L7-L23",
        "Each button emits floorSelected. Context records the payload instead of wiring a second interpreter.",
        machine,
        [("button_3_pushed", panel, {"selected": 3}), ("button_0_pushed", panel, {"selected": 0})],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
