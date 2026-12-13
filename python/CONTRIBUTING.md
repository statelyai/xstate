# Development

Use Python 3.11 or later. Run commands from the repository root.

```sh
python -m venv .venv
source .venv/bin/activate
python -m pip install -e '.[test,typing,validation]'
python tests/typing/check.py
python -m pytest
ruff check
ruff format --check
```

## Compare with XState

Use Node.js 22 and npm. Install the reference outside the checkout.

```sh
reference=$(mktemp -d)
npm install --prefix "$reference" --ignore-scripts xstate@6.0.0-beta.12
export XSTATE_JS="$reference/node_modules/xstate"
python -m pytest tests/test_reference.py
```

Add a data-only definition and representative events to `cases()` for each compatibility regression. For lifecycle changes, test observable outcomes, cancellation, and recovery.

## Run integrations

Use Python 3.12 for the optional dependencies. Ray starts a local cluster. The Temporal test downloads and runs its time-skipping server.

```sh
python -m pip install -e '.[test,pykka,ray,temporal]'
XSTATE_TEST_TEMPORAL=1 python -m pytest
```
