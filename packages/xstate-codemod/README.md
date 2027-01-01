# @xstate/codemod

<!-- CLI commands and transforms from src/cli.ts and src/transforms/index.ts -->
Run `npx @xstate/codemod@beta migrate [globs...] --dry` to review a v5-to-v6 migration. Omit `--dry` to save changes. The default scan includes TypeScript and JavaScript files, excluding `node_modules` and `dist`.

The transforms rename imports, wrap string targets, convert inline `types` declarations to schemas, report APIs requiring manual migration, report `#id.path` targets that v6 no longer resolves, and report in-place writes to actor logic `input`. `--transform name,name` selects transforms.

`--json` prints a single JSON report to stdout, including a `manualSites` list with the file, line, column, API and hint for each manual migration step. `migrate` exits with `0` when no manual migration is needed, `1` on a usage error or invalid migration output, and `2` when manual migration is needed.

<!-- helper binding and output validation from src/util.ts, src/transforms/types-to-schemas.ts and src/runner.ts -->
The codemod supports named, namespace and type-only imports. It checks transformed syntax before saving. Run your application's typecheck and tests after migration, and review any reported manual migration steps.

The `string-targets` transform also wraps inline `xstate/fsm` targets in `on` and `always`, including `setup(...).createFSM` and aliased `createFSM` imports. It preserves string `initial` values. Review separately stored configurations and string-returning transition functions manually.

The `lower-actions` transform inlines supported named `assign` actions as context patches at their call sites. It reports assignments that require manual migration, including assignments with params, shared const definitions, or variables that would resolve to a different binding after inlining. For example, `assign({ items: [] })` reuses one array, so a manual migration should reuse that array at each call site. The transform leaves reported sites unchanged and exits with code 2.

## Baseline and verify

<!-- baseline and verify commands, options, exit codes, and comparison scope from src/cli.ts, src/verify/cli.ts, src/verify/run.ts, and src/verify/diff.ts -->
Use `baseline` and `verify` to check that a migrated machine behaves like the v5 original:

```bash
npx @xstate/codemod@beta baseline <v5-file> [--out <path>]
npx @xstate/codemod@beta verify --baseline <path> <v6-file>
npx @xstate/codemod@beta verify <v5-file> <v6-file>
```

`baseline` records v5 behavior traces before migration. Without `--out`, `baseline` writes to `.xstate-migrate/<export>.baseline.json`.

`verify --baseline <path> <v6-file>` replays the recorded sequences against the v6 file and compares traces step by step. When both versions exist as separate files, `verify <v5-file> <v6-file>` records the baseline and compares both files in one run.

These options configure `baseline` and `verify`:

- `--export <name>` selects the machine export to load.
- `--events <file>` provides event payload cases as JSON.
- `--stubs <file>` configures named actor and delay stubs as JSON.
- `--input <file>` passes JSON as actor `input`.
- `--no-simple-paths` skips simple path traversal when `baseline` times out.
- `--compare <fields>` selects trace fields for `verify`, or adds a field such as `+actions`.
- `--json` prints only the JSON report.

Run `npx @xstate/codemod@beta verify --help` for the full list of options.

`baseline` exits with `0` on success, `1` on a usage or input error, and `4` on a load or run error. `verify` exits with `0` when equivalent, `1` on a usage or input error, `3` when diverged, and `4` on a load or run error.

Exit `0` from `verify` means every compared step matched or had only classified intentional differences. It does not prove full machine equivalence. `verify` checks only the sampled sequences, provided `--events` cases, `--stubs`, and compared trace fields. By default, `verify` excludes `actions` from comparison. A report with `startError` can still exit `0` with later steps untested. Check `startError` and provide `--events` and `--stubs` for the paths that matter before you rely on exit `0`.
