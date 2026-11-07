# Vowen quality and dogfooding

Vowen uses the same utility sources and quality settings it offers to other repositories. `npm run test:dogfood` generates a temporary consumer, checks its source without repairing it, runs its travelling tests, and verifies a second generation has no changes.

## Copy ownership

Vowen supplies individual copies, not a shared runtime or a hierarchy of managed repositories. Each project owns its copied utilities, hooks, settings and tests and can tailor them locally. The project-local `scripts/vowen` directory is only an organizational convention. Copied code must run without access to the Vowen checkout or private Vowen state.

Local `.vowen` metadata records copy provenance and protects edits during an explicitly requested copy. It does not subscribe the project to updates. Private `~/.vowen` usage statistics help discover useful snippets; they are not a source directory that projects import from. There is no fleet, wheelhouse, central producer or synchronized consumer role.

## Commands

- `npm test`: unit tests and retained generated regressions, all `.test.mts`.
- `npm run lint`: Oxfmt check, then Oxlint errors and warnings as failures.
- `npm run test:dogfood`: authored-core checks plus generated-consumer checks.
- `npm run test:generate -- 42 64`: generate permanent tests with seed 42 and 64 inputs per behavior contract; refresh the travelling-test templates.
- `VOWEN_FUZZ_SEED=42 VOWEN_FUZZ_ROUNDS=64 npm run test:fuzz`: generate and execute another round, retaining successful and failing cases for review. No implementation output is recorded as an expected answer.
- `npm run quality:inventory`: refresh the per-method contract backlog.
- `VOWEN_PYTHON=/path/to/python3 node --test test/vowen/wizard-pty.test.mts`: run the six POSIX terminal setup dialogs in temporary repositories. These require an existing Python 3 with its standard `pty` module; without `VOWEN_PYTHON`, the runner uses `python3` on PATH. Missing Python or a non-POSIX host fails clearly instead of skipping. These tests perform no downloads and do not establish Windows terminal behavior.

Oxfmt 0.66.0 and Oxlint 1.81.0 are pinned development tools. Existing installations can be selected with `VOWEN_OXFMT` and `VOWEN_OXLINT`; generation accepts `oxfmt` on PATH as well. Rolldown integration tests use `VOWEN_ROLLDOWN_MODULE`. No runner silently downloads a tool. Missing required lint/format tools fail.

## Copied quality rules

`catalog/settings/oxlintrc.json` and `oxfmtrc.json` are the source of `settings/quality`. Vowen's root copies are generated through its own inline command and checked for drift. The policy includes all 50 built-in rules and correctness/suspicious categories from the existing template, plus its formatting preferences. The custom plugin rules are listed in `catalog/settings/quality-provenance.json`; adapting those is outstanding, not a claimed capability.

The authored lint scope currently covers `src/vowen`, `bin`, `scripts/quality`, `catalog/utilities`, the test renderer, hook sources and `test/vowen` plus retained `test/generated` regressions. The clean consumer exercises quality settings, hashing, JSON reads, subprocesses, safe deletion and the check hook. Package replacements and catalog entries outside that scope are not claimed lint-clean. Expand the dogfood selection as each recipe is adapted; do not suppress failures to make a report green.

## Use the catalog internally

- File-write cleanup and failed snapshot builds use `catalog/utilities/safe-delete.mjs`.
- Snapshot builds and quality scripts use the catalog subprocess runner.
- Hashing, JSON reads and agent detection already use catalog implementations.
- MCP storage uses the caller-rooted storage-paths helper. It preserves private Vowen usage state without making copied utilities depend on that directory.
- The generated check dispatcher embeds `run-check.cjs` from the utility catalog. The native snapshot and ordinary source dispatcher run the same implementation.

Safe deletion requires an explicit root and literal relative descendant. It refuses deleting the root, traversal, protected Git paths and symlink paths; missing files are allowed and other errors propagate. Recursion is explicit. This is an owned-workspace cleanup contract, not protection against concurrent hostile filesystem replacement. The original broad glob-based deletion utility is retained as reference; the Vowen adaptation has a deliberately narrower API.

`utility/storage-paths` keeps cache, state and DLX locations explicit. Call `storagePaths({ root: absoluteProjectPath, cache: absoluteRequestCachePath })`; omitted locations become children of the supplied root. It reads no environment variables, creates no directories and shares no mutable state. Windows drive and UNC paths have value tests; current-drive paths such as `\\cache` are rejected. These locations do not grant deletion permission: cleanup still needs the bounded safe-delete contract.

## Testing and context

There are 20 executable behavior-contract generators. They cover arrays, strings, environment booleans, lexical Windows/POSIX path splitting, hashing, keyed promises, JSON files, subprocess argument preservation, and synchronous/asynchronous safe deletion. Generation produces ordinary `.test.mts` files with reproducible seeds and independent expected values. A failure remains a failing test for investigation. Generated consumer tests are formatted once during generation and copied without needing a formatter at consumer runtime.

Every indexed function/method has a row in `docs/audit/method-quality.json`. Most utility methods still need individual contracts. Existing module suites are recorded separately and are not counted as per-method fuzz coverage. This is not completion of the request to fuzz every method.

## Strict execution coverage

Set `VOWEN_VITEST_DIR` and `VOWEN_ROLLDOWN_MODULE` to existing installations, then run:

```sh
node scripts/quality/run-utilities.mjs --strict
node scripts/quality/run-utility-contracts.mjs --strict
node scripts/quality/merge-coverage.mjs --check
```

Strict runs copy sources to a disposable workspace and neutralize coverage-ignore comments using parser-provided comment offsets. They preserve code positions, string values and original catalog files. The combined report lives in `docs/audit/combined-strict-execution-coverage/`; `scope.json` states exactly what it measures. The check fails until all measured lines, statements, functions and branches execute. It is a utility coverage gate, not a claim that the CLI, MCP, archived templates, replacements and every fuzz contract are finished.

`npm run test:coverage:core` runs native `.mts` tests in a disposable workspace. A separate inspector pass records loaded script bytes before temporary consumers are cleaned up. Only byte-verified copies can contribute to their original source's coverage; changed copies remain uncredited. Reports retain direct execution, copy attribution and combined maps separately. Both passes and source/test freshness checks must pass before a report is published.

`npm run coverage:core` combines those authored-core results with the strict utility suites. It also fails below 100% in the measured scope. Neither gate excludes executable code merely because it is difficult to reach, and neither gate establishes whole-project completion: raw archives, replacement parity and remaining catalog families still need evidence. Windows value fixtures do not replace execution on Windows.

Insertion checks the receiving JavaScript/TypeScript syntax and rejects declaration conflicts. Inline previews retain dependency closure, ownership conflicts, and per-entry readiness in `.vowen/context.json`. Supported utility contracts travel in `.vowen/tests/*.test.mts`. Context-sensitive storage, provider and runtime adaptation remains explicit review work; Vowen does not silently rewrite arbitrary APIs.

## Retention

`catalog/lifecycle.json` classifies entries as active or archived. Archived entries retain their IDs and remain explicitly selectable; active does not mean fully verified. Removed is a local MCP visibility status with a recoverable source. Nothing is automatically deleted. Known defective implementations remain archived rather than being promoted because their category is useful.

## Replacement references

`catalog/packages/manifest.json` maps each original package identity to its Vowen-owned replacement directory. The build uses that map to stage selected packages in a temporary workspace; it does not depend on external source checkouts.

## Higher-model advisor workflow

The implementation agent continues routine work locally. When a transformation's equivalence, an execution-coverage gap, a platform boundary, or repeated failures need deeper review, it asks a higher-model advisor using `.vowen/advisor-policy.json`. The handoff includes exact files, failing inputs, executed evidence and a bounded question. The advisor defaults to read-only review. The implementation agent owns the final decision and must validate it with observable value/result tests; an advisor's approval never substitutes for execution evidence.
