# Vowen quality and dogfooding

Vowen uses the same utility code and quality rules it ships to other repos. `npm run test:dogfood` builds a temp user repo and checks its code without fixing it. It runs the travelling tests and checks that a second build makes no edits.

## Copy ownership

Vowen gives you standalone copies, not a shared runtime or a tree of synced repos. Each project owns its copied utilities, hooks, settings, and tests and can edit them locally. Runtime code goes in `.vowen/scripts/`. Config files go right in `.config/`. Copied code must run without access to the Vowen checkout or private Vowen state.

Local `.vowen` files log copy source and guard local edits when you request a copy. They do not sign the project up for updates. Private `~/.vowen` usage stats help you find useful snippets. Projects never import from that folder.

## Commands

- `npm test`: unit tests and saved generated regressions, all `.test.mts`.
- `npm run lint`: Oxfmt check, then Oxlint errors and warnings as failures.
- `npm run test:dogfood`: authored-core checks plus built-consumer checks.
- `npm run test:generate -- 42 64`: build fixed tests with seed 42 and 64 inputs per behavior rule, and refresh travelling-test templates.
- `VOWEN_FUZZ_SEED=42 VOWEN_FUZZ_ROUNDS=64 npm run test:fuzz`: build and run another round, saving passing and failing cases for review. No code output is saved as a right answer.
- `npm run quality:inventory`: refresh the per-method contract backlog.
- `VOWEN_PYTHON=/path/to/python3 node --test test/vowen/wizard-pty.test.mts`: run the six POSIX terminal setup dialogs in temp repos. These tests need Python 3 with its built-in `pty` module. Without `VOWEN_PYTHON`, the runner uses `python3` on PATH. Missing Python or a non-POSIX host fails clearly instead of skipping. These tests download nothing and do not test Windows terminal behavior.

The command-group check rejects package scripts that only call another script. Package-manager commands like `pnpm install` and lifecycle hooks stay allowed.

Oxfmt 0.66.0 and Oxlint 1.81.0 are pinned dev tools. Pick existing installs with `VOWEN_OXFMT` and `VOWEN_OXLINT`. Generation also takes `oxfmt` on PATH. Rolldown tests use `VOWEN_ROLLDOWN_MODULE`. No runner downloads tools silently. Missing required lint or format tools fail.

## Copied quality rules

`packages/lint/settings/oxlintrc.json` and `oxfmtrc.json` are the source for `settings/quality`. Vowen builds its own root copies with its inline command and checks them for drift. The rules include all 50 built-in rules and the old template's formatting rules. They also include its correctness and suspicious rule sets. Custom plugin rules live in `packages/lint/settings/quality-provenance.json`; porting those is pending work, not a shipped feature.

The authored lint scope covers `src/vowen`, `bin`, `scripts/quality`, `packages/pasta/src`, the test renderer, hook sources, `test/vowen`, and saved `test/generated` regressions. The clean consumer tests quality rules, hashing, JSON reads, child processes, safe deletion, and the check hook. Package drop-ins and catalog items outside that scope are not claimed lint-clean. Grow the dogfood set as you port each recipe. Never hide failures to make a report pass.

## Use the catalog internally

- File-write cleanup and failed snapshot builds use `packages/pasta/src/safe-delete.mts`.
- Snapshot builds and quality scripts use the catalog subprocess runner.
- Hashing, JSON reads, and agent checks already use catalog code.
- MCP storage uses the caller-rooted `storage-paths` helper. It keeps private Vowen usage state safe without tying copied tools to that folder.
- The built check runner embeds `run-check.cjs` from the utility catalog. The native snapshot and plain source runner execute the same code.

Safe deletion needs an explicit root and a plain relative child path. It blocks deleting the root, path traversal, protected Git paths, and symlinks. Missing files pass, and other errors bubble up. Recursion requires an explicit flag. This guards owned-workspace cleanup, not hostile concurrent disk swaps. The broad glob-based delete helper stays as reference; Vowen's version uses a tighter API.

`utility/storage-paths` keeps cache, state, and DLX paths explicit. Call `storagePaths({ root: absoluteProjectPath, cache: absoluteRequestCachePath })`; omitted paths sit under the supplied root. It reads no env vars, makes no folders, and shares no mutable state. Windows drive and UNC paths have value tests; current-drive paths like `\\cache` fail. These paths do not grant delete rights; cleanup still needs the bounded safe-delete rule.

## Testing and context

Vowen has 20 runnable behavior-contract generators. They test arrays, strings, env booleans, Windows/POSIX path splits, and hashing. They also test keyed promises, JSON files, subprocess arg passing, and sync or async safe delete. Generation outputs plain `.test.mts` files with fixed seeds and separate expected results. Any failure stays a failing test to inspect. Consumer tests are formatted once at build time and copied without needing a formatter later.

Every indexed function or method has a row in `docs/audit/method-quality.json`. Most utility methods still need their own contracts. Module suites are logged separately and do not count as per-method fuzz coverage. This does not finish the goal to fuzz every method.

## Strict execution coverage

Set `VOWEN_VITEST_DIR` and `VOWEN_ROLLDOWN_MODULE` to existing installations, then run:

```sh
node scripts/quality/pasta/run.mts --strict
node scripts/quality/pasta/contracts.mts --strict
node scripts/cover/merge.mts --check
```

Strict runs copy source files to a temp workspace and turn off coverage-ignore comments using parser comment offsets. They keep code positions, string values, and catalog files intact. The combined report lives in `docs/audit/combined-strict-execution-coverage/`. `scope.json` lists what it measures. The check fails until every measured line, statement, function, and branch runs. This is a utility coverage gate. It does not mean the CLI, MCP, old templates, drop-ins, or all fuzz contracts are done.

`pnpm run test:cover:native` runs native `.mts` tests in a temp workspace. A second inspector pass logs loaded script bytes before temp repos are cleaned up. Only byte-matched copies add to their source's coverage; edited copies get no credit. Direct runs and copied-source credit stay auditable. The runner writes separate `src/` and `scripts/` coverage maps and summaries. Both passes and source/test freshness checks must pass before a report goes out.

`pnpm run cover` gathers native coverage and writes separate reports for `src/`, root `scripts/`, and adopter `.vowen/scripts/`. It never merges their maps. Run `pnpm run cover:src`, `pnpm run cover:scripts`, or `pnpm run cover:dotvowen` for a single report. Pass `-- --glob '*test name*'` to any scoped command to estimate coverage from matching test names. `*` matches any chars, and `?` matches one char. An estimate at 99% triggers a full scoped run before it reports a verified score. Without a glob, the command runs the full test list for that scope. Each report can merge passing suite or shard outputs from its matching `docs/audit/coverage-runs/<category>/<run>/` folder. Each run folder holds `coverage-final.json` and `scope.json`. `scope.json` has `passed: true`, `run`, `suite`, `shard`, `platform`, `arch`, `node`, and `sourceVersions`. `sourceVersions` is an array of `{ "file", "sha256" }` for covered source files. Runs must match the native run's OS, arch, Node version, and current source bytes; cross-group files fail. The README coverage badge uses source coverage only; script reports are audit logs and never feed a badge. Reports live under `docs/audit/combined-src-execution-coverage/`, `combined-scripts-execution-coverage/`, and `combined-dotvowen-scripts-execution-coverage/`. Windows value tests do not replace real runs on Windows. Coverage tools live in `scripts/cover/*.mts` with matching tests in `test/scripts/cover/`.

Insertion checks the target JavaScript/TypeScript syntax and blocks name clashes. Inline previews keep dep trees, edit clashes, and per-item readiness in `.vowen/context.json`. Supported utility contracts travel in `.vowen/tests/*.test.mts`. Storage, provider, and runtime choices need manual review; Vowen never rewrites arbitrary APIs silently.

## Retention

`src/vowen/catalog/lifecycle.json` marks items as active or archived. Archived items keep their IDs and stay selectable; active does not mean fully tested. Removed is a local MCP view status with recoverable source. Nothing gets deleted on its own. Known buggy code stays archived instead of being promoted only because its topic is useful.

## Replacement references

`packages/pasta/packages/manifest.json` maps each old package name to its Vowen replacement folder. The build uses that map to stage picked packages in a temp workspace. It does not need external source checkouts.

## Higher-model advisor workflow

The coding agent handles routine work locally. When a code change's equivalence, a coverage gap, an OS boundary, or repeated errors need deeper review, it asks a higher-model advisor via `.vowen/advisor-policy.json`. The handoff includes exact files, failing inputs, test logs, and one bounded question. The advisor defaults to read-only review. The coding agent owns the final choice and must prove it with real value and result tests. An advisor's sign-off never replaces test runs.
