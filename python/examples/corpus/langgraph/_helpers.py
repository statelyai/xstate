"""Common builders and handlers for this collection."""

from xstate import Machine, state
from xstate import transition as go


def _graph(start, edges, **context):
    """Represent the node awaiting a result as the active state."""
    nodes = {
        node: state(
            on={
                event: go(target) if isinstance(target, str) else target
                for event, target in routes.items()
            }
        )
        for node, routes in edges.items()
    }
    nodes["END"] = state(type="final")
    return Machine({"initial": start, "context": context, "states": nodes})


def _message(next_node, *, limit=None):
    def append(scope, enq):
        count = scope.context["messages"] + 1
        finish = limit is not None and count > limit
        return go("END" if finish else next_node, context={"messages": count})

    return append


def _save(field, target):
    return lambda scope, enq: go(target, context={field: scope.event["value"]})
