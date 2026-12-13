"""Toggle nested formatting regions together.

Run with python -m examples.corpus.sismic.writer
"""

from xstate import Machine, state, transition

from ..case import Case


def append(text):
    return lambda s, enq: transition(context={"output": s.context["output"] + text})


def style(name):
    key = name[0]
    return state(
        initial="off",
        states={
            "off": state(on={event: transition("on") for event in ("toggle", f"toggle_{name}")}),
            "on": state(
                entry=append(f"[{key}]"),
                exit=append(f"[/{key}]"),
                on={event: transition("off") for event in ("toggle", f"toggle_{name}")},
            ),
        },
    )


machine = Machine(
    {
        "initial": "active",
        "context": {"output": ""},
        "states": {
            "active": state(
                type="parallel",
                states={
                    "listening": state(
                        on={
                            "leave": transition("#finished"),
                            "keyPress": lambda s, enq: transition(
                                context={"output": s.context["output"] + s.event["key"]}
                            ),
                        }
                    ),
                    "options": state(
                        type="parallel", states={"bold": style("bold"), "italic": style("italic")}
                    ),
                },
            ),
            "finished": state(type="final"),
        },
    }
)

styled = {"active": {"listening": {}, "options": {"bold": "on", "italic": "on"}}}


cases = (
    Case(
        "writer",
        "Toggle nested formatting regions together",
        "https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/docs/examples/writer_options.yaml#L3-L56",
        "The listener appends typed characters. On leave, XState closes italic first and Sismic closes bold first.",
        machine,
        [
            ("toggle", styled, {"output": "[b][i]"}),
            ({"type": "keyPress", "key": "X"}, styled),
            ("leave", "finished", {"output": "[b][i]X[/i][/b]"}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
