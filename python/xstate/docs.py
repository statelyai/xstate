"""Print the authoring guide and example shipped with this installation."""

import argparse
from importlib.resources import files


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--example", action="store_true", help="Print executable Python only")
    args = parser.parse_args()
    package = files("xstate")
    example = package.joinpath("checkout.py").read_text(encoding="utf-8")
    if args.example:
        print(example, end="")
        return
    print(package.joinpath("agents.md").read_text(encoding="utf-8"))
    print("## Complete checkout example\n\n```python")
    print(example, end="")
    print("```")


if __name__ == "__main__":
    main()
