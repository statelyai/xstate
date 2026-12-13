"""Common builders and handlers for this collection."""

from xstate import Machine


def _flow(initial, states, **context):
    return Machine({"context": context, "initial": initial, "states": states})
