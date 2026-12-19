"""Check the example and verify every negative case with both checkers."""

import json
import re
import subprocess
import sys
from pathlib import Path

invalid = Path("tests/typing/invalid.py")
expected = {i for i, line in enumerate(invalid.read_text().splitlines(), 1) if "# error" in line}
mypy = [sys.executable, "-m", "mypy", "--strict", "--follow-imports=silent"]
pyright = ["pyright", "--pythonpath", sys.executable]
files = json.loads(Path("pyrightconfig.json").read_text())["include"]
subprocess.run([*mypy, *files], check=True)
subprocess.run(pyright, check=True)
for command in (mypy, pyright + ["--outputjson"]):
    result = subprocess.run([*command, str(invalid)], capture_output=True, text=True)
    if command == mypy:
        errors = {int(i) for i in re.findall(r"invalid.py:(\d+): error:", result.stdout)}
    else:
        errors = {
            e["range"]["start"]["line"] + 1
            for e in json.loads(result.stdout)["generalDiagnostics"]
            if e["severity"] == "error"
        }
    if result.returncode != 1 or errors != expected:
        raise SystemExit(
            f"{command}: missing {expected - errors}, unexpected {errors - expected}\n{result.stdout}{result.stderr}"
        )
    checker = "mypy" if command == mypy else "pyright"
    print(f"{checker} rejected {len(errors)} invalid examples")
