"""Run the whole corpus or inspect a specific trace."""

import argparse
import json

from .catalog import collections, machines


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", nargs="?", help="Group or group/case")
    parser.add_argument("--list", action="store_true", help="List case identifiers and titles")
    parser.add_argument(
        "--restore", action="store_true", help="Resume from a JSON checkpoint before each step"
    )
    parser.add_argument(
        "--index", action="store_true", help="Print machine paths and upstream sources as JSON"
    )
    args = parser.parse_args()
    if args.index:
        print(
            json.dumps(
                {
                    f"{group}/{case.slug}": {"file": str(path), "source": case.source}
                    for group, path, cases in machines()
                    for case in cases
                },
                indent=2,
            )
        )
        return
    count = steps = 0
    for group, cases in collections().items():
        for case in cases:
            name = f"{group}/{case.slug}"
            if args.target not in (None, group, name):
                continue
            count += 1
            if args.list:
                print(name, case.title)
                continue
            snapshots = list(case.trace(restore=args.restore))
            steps += len(case.steps)
            if args.target == name:
                print(case.title, case.source, case.notes, sep="\n")
                events = [None, *(step[0] for step in case.steps)]
                for event, snapshot in zip(events, snapshots, strict=True):
                    print(
                        json.dumps(
                            {
                                "event": event,
                                "value": snapshot.value,
                                "context": snapshot.context,
                                "status": snapshot.status,
                            },
                            ensure_ascii=False,
                        )
                    )
    if not count:
        parser.error(f"Unknown target {args.target!r}. Use --list to find cases.")
    if not args.list:
        print(f"Passed {count} scenarios, {steps} steps")


if __name__ == "__main__":
    main()
