"""Common builders and handlers for this collection."""

from xstate import state, transition

FINAL = state(type="final")


def chain(first, *links):
    """Build a compound state that finishes at the last destination."""
    children = {}
    source = first
    for event, destination in links:
        children[source] = state(on={event: transition(destination)})
        source = destination
    children[source] = FINAL
    return state(initial=first, states=children)


def threshold(level, target):
    return lambda scope, enq: transition(target) if scope.context["ring_power"] >= level else None


def in_state(name):
    return {"type": "@xstate.stateIn", "params": {"stateId": "#" + name}}
