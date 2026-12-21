"""Count completed dance sequences.

Run with python -m examples.corpus.transitions.dancer
"""

from xstate import Machine, state, transition

from ..case import Case


def finish_step(scope, enq):
    return transition("start", context={"moves_done": scope.context["moves_done"] + 1})


machine = Machine(
    {
        "initial": "start",
        "context": {"moves_done": 0},
        "states": {
            "start": state(on={"step": transition("left_food_left")}),
            "left_food_left": state(on={"step": transition("left")}),
            "left": state(on={"step": transition("right_food_right")}),
            "right_food_right": state(on={"step": finish_step}),
        },
    }
)

cases = (
    Case(
        "dancer",
        "Count completed dance sequences",
        "https://github.com/pytransitions/transitions/blob/bd42b38f3627e6bca7274fb4d9af2e105f75da7c/examples/Playground.ipynb#L128-L155",
        "Replay one dancer without sleeps. Preserve the notebook's spelling of each step and count only returns to start.",
        machine,
        [
            ("step", "left_food_left"),
            ("step", "left"),
            ("step", "right_food_right"),
            ("step", "start", {"moves_done": 1}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
