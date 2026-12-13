"""Servo optimizer lifecycle.

Run with python -m examples.corpus.statesman.servo
"""

from xstate import Machine, state, transition

from ..case import Case
from ._helpers import record_fields


def report_progress(scope, enq):
    value = scope.event.get("progress")
    if not isinstance(value, int) or value >= 100:
        return transition("analyzing")
    previous = scope.context.get("progress")
    if previous is not None and value < previous:
        return {"reject": [{"type": "progress.regressed"}]}
    return transition(context={"progress": value})


def optimizer():
    operations = {
        "request_description": transition("awaiting_description"),
        "request_measurement": transition("awaiting_measurement"),
        "recommend_adjustments": transition("awaiting_adjustment"),
    }
    reset = {
        "description": None,
        "connected": False,
        "progress": None,
        "error": None,
        "command": None,
    }
    sleep = state(entry=transition(context={"command": "sleep"}))
    return Machine(
        {
            "initial": "ready",
            "on": {
                "reset": transition(".ready"),
                "say_hello": transition(context={"connected": True}),
                "say_goodbye": transition(context={"connected": False}),
                "done": transition(".done"),
                "fail": record_fields(".failed", "error"),
            },
            "states": {
                "ready": state(entry=transition(context=reset), on={**operations}),
                "analyzing": state(
                    entry=transition(context={"progress": None, "command": None}), on={**operations}
                ),
                "awaiting_description": state(
                    entry=transition(context={"command": "describe"}),
                    on={"submit_description": record_fields("analyzing", "description")},
                ),
                "awaiting_measurement": state(
                    entry=transition(context={"command": "measure"}),
                    on={"submit_measurement": report_progress},
                ),
                "awaiting_adjustment": state(
                    entry=transition(context={"command": "adjust"}),
                    on={"complete_adjustments": report_progress},
                ),
                "done": sleep,
                "failed": sleep,
            },
        }
    )


machine = optimizer()


cases = (
    Case(
        "servo-description",
        "Receive a connected servo’s description",
        "https://github.com/opsani/servox/blob/6e3d2223150bd329dccf9555fdc2ab0e2adfac0b/tests/fake.py#L110-L188",
        "Use Servo’s optimizer test double. Internal greeting and farewell events preserve the pending operation. The description is plain data.",
        machine,
        [
            ("say_hello", "ready", {"connected": True}),
            ("request_description", "awaiting_description", {"command": "describe"}),
            ("say_goodbye", "awaiting_description", {"connected": False}),
            (
                {"type": "submit_description", "description": {"cpu": 2}},
                "analyzing",
                {"command": None, "description": {"cpu": 2}},
            ),
        ],
    ),
    Case(
        "servo-progress",
        "Accept incremental measurements and reject regressions",
        "https://github.com/opsani/servox/blob/6e3d2223150bd329dccf9555fdc2ab0e2adfac0b/tests/fake.py#L157-L213",
        "Reuse the Servo test double. A backward report yields an XState rejection instead of raising a validation exception.",
        machine,
        [
            ("request_measurement", "awaiting_measurement", {"command": "measure"}),
            (
                {"type": "submit_measurement", "progress": 60},
                "awaiting_measurement",
                {"progress": 60},
            ),
            (
                {"type": "submit_measurement", "progress": 35},
                "awaiting_measurement",
                {"progress": 60},
            ),
            (
                {"type": "submit_measurement", "progress": None},
                "analyzing",
                {"progress": None, "command": None},
            ),
        ],
    ),
    Case(
        "servo-recovery",
        "Fail an adjustment, reset and finish a second attempt",
        "https://github.com/opsani/servox/blob/6e3d2223150bd329dccf9555fdc2ab0e2adfac0b/tests/fake.py#L218-L256",
        "Reuse the Servo test double. Record the error as text, reduce command responses to names and omit adjustment descriptors.",
        machine,
        [
            ("recommend_adjustments", "awaiting_adjustment", {"command": "adjust"}),
            (
                {"type": "fail", "error": "offline"},
                "failed",
                {"command": "sleep", "error": "offline"},
            ),
            ("reset", "ready", {"error": None, "command": None}),
            ("recommend_adjustments", "awaiting_adjustment"),
            ("complete_adjustments", "analyzing"),
            ("done", "done", {"command": "sleep"}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
