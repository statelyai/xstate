"""Select floors and return to ground.

Run with python -m examples.corpus.sismic.elevator
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import after


def select_floor(scope, enq):
    return transition(context={"destination": scope.event["floor"]})


def close_doors(scope, enq):
    if scope.context["destination"] != scope.context["current"]:
        return transition("doorsClosed", context={"doors_open": False})


def travel(scope, enq):
    distance = scope.context["destination"] - scope.context["current"]
    if distance:
        return transition("movingUp" if distance > 0 else "movingDown")
    return transition("doorsOpen", context={"doors_open": True})


def move(delta):
    return state(
        entry=lambda scope, enq: transition(context={"current": scope.context["current"] + delta}),
        always=transition("doorsClosed"),
    )


machine = Machine(
    {
        "context": {"current": 0, "destination": 0, "doors_open": True},
        "type": "parallel",
        "states": {
            "movingElevator": state(
                initial="doorsOpen",
                states={
                    "doorsOpen": state(
                        always=close_doors,
                        after={
                            10000: lambda scope, enq: (
                                transition(
                                    "doorsClosed", context={"destination": 0, "doors_open": False}
                                )
                                if scope.context["current"] > 0
                                else None
                            )
                        },
                    ),
                    "doorsClosed": state(always=travel),
                    "movingUp": move(1),
                    "movingDown": move(-1),
                },
            ),
            "floorListener": state(
                initial="floorSelecting",
                states={"floorSelecting": state(on={"floorSelected": select_floor})},
            ),
        },
    }
)

parked = {"movingElevator": "doorsOpen", "floorListener": "floorSelecting"}


cases = (
    Case(
        "elevator",
        "Select floors and return to ground",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/docs/examples/elevator/elevator.yaml#L3-L52",
        "Movement settles one floor at a time. The direction states sit directly under movingElevator and the trace supplies the ten-second timer.",
        machine,
        [
            ({"type": "floorSelected", "floor": 7}, parked, {"current": 7, "doors_open": True}),
            ({"type": "floorSelected", "floor": 4}, parked, {"current": 4}),
            (after("movingElevator.doorsOpen", 10000), parked, {"current": 0, "destination": 0}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
