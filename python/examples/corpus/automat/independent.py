"""Two machines on one instance.

Run with python -m examples.corpus.automat.independent
"""

from xstate import Machine, state, transition

from ..case import Case

machine = Machine(
    {
        "type": "parallel",
        "states": {
            "initialA": state(on={"inputA": transition(context={"a": "A"})}),
            "initialB": state(on={"inputB": transition(context={"b": "B"})}),
        },
    }
)

cases = (
    Case(
        "independent",
        "Two machines on one instance",
        "https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/src/automat/_test/test_methodical.py#L119-L159",
        "Parallel regions stand in for two MethodicalMachine descriptors with separate outputs.",
        machine,
        [
            ("inputA", {"initialA": {}, "initialB": {}}, {"a": "A"}),
            ("inputB", {"initialA": {}, "initialB": {}}, {"a": "A", "b": "B"}),
        ],
    ),
)

if __name__ == "__main__":
    for case in cases:
        print(case.slug, case.run().value)
