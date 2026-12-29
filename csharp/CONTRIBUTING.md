# Contributing

## Build and test

This library lives in the `csharp/` folder of the [XState monorepo](https://github.com/statelyai/xstate).
Run the commands below from `csharp/`. Requires the .NET 10 SDK (pinned in `global.json`).

```bash
dotnet build XState.slnx
dotnet test XState.slnx
```

CI (`.github/workflows/csharp.yml` at the repository root) runs the same on every PR and
push to `next` that touches `csharp/` or the shared tests in `conformance/`. The W3C SCXML suite must match
[CONFORMANCE.md](CONFORMANCE.md) exactly: an unexpected pass fails the run, same as an
unexpected failure. Update the `KnownFailing` list and CONFORMANCE.md together.

A test of how a statechart behaves belongs in [`conformance/`](../conformance/README.md), where
every implementation runs it, not in this folder. `SharedConformanceTests` reads those files.
A shared case C# cannot match yet goes in its `KnownDifferences` with the reason.

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/). Release Please reads
the commits that touch `csharp/` to pick the next version and write the changelog:

| Prefix | Effect |
|---|---|
| `fix:` | patch bump, listed under Bug Fixes |
| `feat:` | minor bump, listed under Features |
| `feat!:` or `BREAKING CHANGE:` footer | major bump (while pre-1.0: minor) |
| `chore:`, `docs:`, `ci:`, `test:`, `refactor:` | no release, not in changelog |

Squash-merge PRs and make the squash title the conventional commit.

## Releasing

Releases are automated and separate from the Changesets flow that publishes the npm
packages. Do not edit `<Version>` in `Directory.Build.props` or `CHANGELOG.md` by hand.

1. Merge PRs to `next` as usual.
2. Release Please (`csharp-release-please.yml`) keeps a PR open titled
   `chore(next): release csharp <version>`. It bumps
   `<Version>` and updates `CHANGELOG.md`. Review the changelog there.
3. Merge that PR. This creates a draft GitHub release and runs `csharp-release.yml`, which builds,
   tests, runs the W3C gate, packs, and pushes `XState` and `XState.Scxml` to nuget.org.
4. On success the workflow publishes the release, which creates the `csharp-v<version>` tag.
   On failure nothing is public: fix on `next`, then re-run the failed workflow.

Releases before 0.1.0-beta.2 were tagged `v<version>` in the former
[statelyai/xstate-csharp](https://github.com/statelyai/xstate-csharp) repository.

### Versioning

Pre-1.0: `feat:` bumps minor, `fix:` bumps patch. Versions are beta prereleases
(`0.1.0-beta.1`, ...). To go stable, remove `prerelease`, `prerelease-type`, and
`versioning` from `csharp/release-please-config.json`.

### Publishing credentials

NuGet uses Trusted Publishing (OIDC): nuget.org holds a policy for
`statelyai/xstate` + `csharp-release.yml`, packages `XState*`, owner `davidkpiano`.
No API key secret exists. `NuGet/login@v1` exchanges the workflow's OIDC token for a
short-lived key. Manage the policy at https://www.nuget.org/account/trustedpublishing.

Optional: a `RELEASE_PLEASE_TOKEN` repo secret (fine-grained PAT with contents and
pull-requests write) makes the release PR open as a user so CI runs on it. Without it the
PR still works; `release.yml` runs the full suite before publishing regardless.

### Manual release

Pushing a `csharp-v<Version>` tag matching `Directory.Build.props` also runs
`csharp-release.yml`.
Use only if the automation is broken.
