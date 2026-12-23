"""Common builders and handlers for this collection."""

from xstate import transition


def after(state_id, ms):
    return {"type": "xstate.after", "stateId": state_id, "delay": ms}


def count_floor(scope, enq):
    delta = {"movingUp": 1, "movingDown": -1}.get(scope.event["state"])
    if delta:
        return transition(context={"floor": scope.context["floor"] + delta})


def movement(scope, enq):
    if scope.event["state"] == "moving":
        return transition("moving" if scope.event["type"] == "state entered" else "standing")


depart = {"type": "state entered", "state": "moving"}

up = {"type": "state entered", "state": "movingUp"}

arrive = {"type": "state exited", "state": "moving"}
