# Development

This library lives in the `python/` folder of the [XState monorepo](https://github.com/statelyai/xstate).
Use Python 3.11 or later. Run the commands below from `python/`.
CI (`.github/workflows/python.yml` at the repository root) runs on every PR that touches `python/`.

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
python -m pytest tests/test_reference.py tests/test_upstream.py
```

Add a data-only definition and representative events to `cases()` for each compatibility regression. For lifecycle changes, test observable outcomes, cancellation, and recovery.

## Run SCXML tests

Install the test dependencies above, then fetch and run the [SCION suite](tests/upstream/README.md#scxml).
Use only trusted fixtures. The adapter executes their ECMAScript in QuickJS.
The optional Basic HTTP test needs a local loopback socket.

```sh
python -m pip install -r tests/requirements-scxml.txt
sh tests/upstream/fetch.sh
SCXML_TESTS=.audit/scion/package/test python -m pytest tests/test_scxml.py
```

## Run integrations

Use Python 3.12 for the optional dependencies. Ray starts a local cluster. The Temporal test downloads and runs its time-skipping server.

```sh
python -m pip install -e '.[test,pykka,ray,temporal]'
XSTATE_TEST_TEMPORAL=1 python -m pytest
```

## Release

Python releases are separate from the Changesets flow that publishes the npm packages.

1. Bump `version` in `pyproject.toml` and merge to `next`.
2. Publish a GitHub release tagged `python-v<version>`, for example `python-v1.0.1`.
3. `.github/workflows/python-release.yml` runs the tests, builds, and publishes `xstate` to PyPI with Trusted Publishing.

Releases up to 1.0.0 were tagged `v<version>` in the former [statelyai/xstate-python](https://github.com/statelyai/xstate-python) repository.
