"""Common builders and handlers for this collection."""

from xstate import Machine, state, transition


def flow(initial, edges, **context):
    """Expand a flat, source-oriented transition table."""
    return Machine(
        {
            "context": context,
            "initial": initial,
            "states": {
                name: state(
                    on={
                        event: transition(result) if isinstance(result, str) else result
                        for event, result in on.items()
                    }
                )
                for name, on in edges.items()
            },
        }
    )
