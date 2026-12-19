"""Common builders and handlers for this collection."""

from xstate import Machine, state


def workflow(initial, **states):
    return Machine(
        {"initial": initial, "states": {name: state(on=on) for name, on in states.items()}}
    )
