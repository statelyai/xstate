"""Common builders and handlers for this collection."""

from xstate import transition


def count(field):
    return lambda s, enq: transition(context={field: s.context.get(field, 0) + 1})


def record_fields(target, *fields):
    def handle(scope, enq):
        return transition(target, context={k: scope.event[k] for k in fields})

    return handle


def enter(name):
    return {"type": "enter", "state": name}
