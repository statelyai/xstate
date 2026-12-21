"""Load, program and interrupt a cooking cycle.

Run with python -m examples.corpus.sismic.microwave
"""

from xstate import Machine, state, transition

from ..case import Case


def tick(delta):
    return lambda scope, enq: transition(context={"timer": scope.context["timer"] + delta})


machine = Machine(
    {
        "context": {"timer": 0},
        "initial": "door closed",
        "on": {"cooking_stop": transition(context={"timer": 0})},
        "states": {
            "door closed": state(
                initial="closed without item",
                states={
                    "closed without item": state(
                        on={"door_opened": transition("#door opened.opened without item")}
                    ),
                    "closed with item": state(
                        initial="program mode",
                        on={
                            "timer_inc": tick(1),
                            "timer_dec": lambda s, enq: (
                                transition(context={"timer": s.context["timer"] - 1})
                                if s.context["timer"] >= 0
                                else None
                            ),
                            "timer_reset": transition(context={"timer": 0}),
                            "door_opened": transition("#door opened.opened with item"),
                        },
                        states={
                            "program mode": state(
                                initial="not ready",
                                states={
                                    "not ready": state(
                                        always=lambda s, enq: (
                                            transition("ready") if s.context["timer"] > 0 else None
                                        )
                                    ),
                                    "ready": state(
                                        always=lambda s, enq: (
                                            transition("not ready")
                                            if not s.context["timer"]
                                            else None
                                        ),
                                        on={"cooking_start": transition("#cook")},
                                    ),
                                },
                            ),
                            "cooking mode": state(
                                id="cook",
                                entry=lambda s, enq: enq.emit("heating_on"),
                                exit=lambda s, enq: enq.emit("heating_off"),
                                on={"timer_tick": tick(-1)},
                                always=lambda s, enq: (
                                    transition("program mode") if not s.context["timer"] else None
                                ),
                            ),
                        },
                    ),
                },
            ),
            "door opened": state(
                initial="opened without item",
                states={
                    "opened without item": state(
                        on={
                            "item_placed": transition("opened with item"),
                            "door_closed": transition("#door closed"),
                        }
                    ),
                    "opened with item": state(
                        on={
                            "item_removed": transition("opened without item"),
                            "door_closed": transition("#door closed.closed with item"),
                        }
                    ),
                },
            ),
        },
    }
)


def loaded(mode):
    return {"door closed": {"closed with item": mode}}


cases = (
    Case(
        "microwave",
        "Load, program and interrupt a cooking cycle",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/docs/examples/microwave/microwave.yaml#L19-L110",
        "Retain the door, item and timer logic. Omit the power controls, display, lamp and turntable.",
        machine,
        [
            ("door_opened", {"door opened": "opened without item"}),
            ("item_placed", {"door opened": "opened with item"}),
            ("door_closed", loaded({"program mode": "not ready"})),
            ("cooking_start", loaded({"program mode": "not ready"})),
            ("timer_inc", loaded({"program mode": "ready"}), {"timer": 1}),
            ("timer_dec", loaded({"program mode": "not ready"}), {"timer": 0}),
            ("timer_inc", loaded({"program mode": "ready"}), {"timer": 1}),
            ("cooking_start", loaded("cooking mode")),
            ("door_opened", {"door opened": "opened with item"}),
            ("item_removed", {"door opened": "opened without item"}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
