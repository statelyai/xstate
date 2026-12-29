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

The tests of statechart behavior are shared with every implementation and live in [`conformance/`](../conformance/README.md). Python reads them from there and needs no Node.js to run them.

```sh
python -m pytest tests/test_reference.py tests/test_upstream.py
```

For each compatibility regression, add a data-only definition and representative events to `conformance/reference/cases.json` and record what JavaScript does, as that folder's README describes. A case Python cannot match yet goes in `KNOWN_DIFFERENCES` in `tests/test_reference.py` with the reason. For lifecycle changes, test observable outcomes, cancellation, and recovery.

## Run SCXML tests

Install the test dependencies above, then fetch and run the [SCION suite](tests/scxml.md).
Use only trusted fixtures. The adapter executes their ECMAScript in QuickJS.
The optional Basic HTTP test needs a local loopback socket.

```sh
python -m pip install -r tests/requirements-scxml.txt
sh ../conformance/scxml/fetch.sh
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
