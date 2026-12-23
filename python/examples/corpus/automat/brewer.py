"""Remember coffee beans.

Run with python -m examples.corpus.automat.brewer
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "initial": "dont_have_beans",
        "states": {
            "dont_have_beans": state(
                on={"put_in_beans": lambda s, enq: transition("have_beans", input=s.event["beans"])}
            ),
            "have_beans": state(
                on={
                    "brew_button": lambda s, enq: transition(
                        "dont_have_beans", context={"cup": s.input}
                    )
                }
            ),
        },
    }
)

cases = (
    Case(
        "brewer",
        "Remember coffee beans",
        "https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/docs/examples/io_coffee_example.py#L24-L48",
        "Expose the beans used for the last cup in context in place of a return string.",
        machine,
        [
            ({"type": "put_in_beans", "beans": "Arabica"}, "have_beans"),
            ("brew_button", "dont_have_beans", {"cup": "Arabica"}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
