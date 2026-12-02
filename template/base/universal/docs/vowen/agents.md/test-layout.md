# Test ownership and enforcement

Place tests of vowen-owned subjects under `test/vowen/` and tests of repository-owned subjects under `test/repo/`. The namespace identifies the subject's ownership. The [test layout](../testing/layout.md) explains the directories. The [testing practices](../testing/practices.md) explain how to choose assertions and fixtures.

## Separate subject ownership from distribution

Vowen authors tests of shared scripts, hooks, and lint rules under its root `test/vowen/`. Tests of Vowen's repository-owned release tooling belong under `test/repo/`. Tests that exercise template code import its canonical source under `template/base/universal/`.

The distribution manifest selects which tests, setup files, and helpers ship to members. In Vowen, `scripts/repo/commit-sync/manifest/bundle.json` declares these selections, and `vowen-files.json` records the expanded inventory. A new root `test/vowen/` case remains a Vowen validation asset until the manifest selects it for distribution.

Keep `*.test.*` cases out of the distributed `.claude/hooks/vowen`, `.config/oxlint-plugin`, and `.git-hooks` tooling trees. Declare distributed test cases under the test tree. Shared helpers and setup files do not form a separate test tier.

Test filenames may match the source module, add a descriptive suffix, or name the behavior. Directory placement is mandatory; matching filenames are optional.

Script tests retain every source directory after `.vowen/scripts/` or `scripts/repo/`. The [script path mapping](../testing/layout.md#choose-a-directory) gives both ownership forms. `tests-are-mirror-named --paths <test-path>` checks this mapping and retains ambiguous subject candidates in its diagnostics.

## Test behavior and code structure

Assert returned values, exit codes, structured identifiers, and state changes. Do not assert Markdown or source wording, including generated files and snapshots. A stable section title or similar structural marker requires a local allowance comment explaining its contract. The [wording rule](../testing/quality.md#do-not-test-document-or-source-wording) gives the syntax. Do not embed authorization phrases in tests. When the identity of a rule matters, assert its stable machine-readable identifier.

Execute the actual implementation. A test that copies the implementation can repeat its defect. For code-structure checks, use a parser and inspect the relevant syntax nodes. Matching source text cannot establish whether a call executes. Follow the [test quality practices](../testing/quality.md).

## Isolate processes and files

Follow the [isolation practices](../testing/isolation.md) for temporary directories, subprocess environments, shared state, and cleanup.

Build a child's environment in this order:

1. Remove inherited values that could redirect the tool.
2. Set the fixture's home, cache, configuration, and working paths.
3. Apply the values required by the individual test.

Run availability probes with the same isolation as the commands they precede. A version or help command may initialize caches. Verify that the required tool still runs after changing its environment. Do not accept an unexpected skip as a successful test.

The module `.vowen/scripts/prose/test-isolation-law.mts` defines the shared isolation clauses and `ISOLATED_ENV_VARS`. Use that module when implementing or reviewing a helper. Tools can read variables that take precedence over `HOME`, so a temporary home alone is insufficient.

## Use the existing enforcers

| Enforcer                           | Responsibility                                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------------- |
| `prefer-vitest-guard`              | It routes JavaScript and TypeScript tests through the repository's test wrapper.                  |
| `no-vitest-double-dash-guard`      | It rejects a separator that can prevent the intended file argument from reaching the test runner. |
| `no-test-in-scripts-guard`         | It keeps test suites out of the scripts tree.                                                     |
| `test-script-defers-guard`         | It requires package test scripts to use the supported wrapper.                                    |
| `vowen/no-source-content-tests`    | It rejects assertions about Markdown and source wording, including generated output.              |
| `tests-are-mirror-named --paths`   | It checks complete script-relative test paths and reports ambiguous subjects.                     |
| `synced-vowen-trees-have-no-tests` | It rejects test cases in distributed tooling trees.                                               |
| The sync manifest                  | It selects distributed test cases, setup, and helpers independently of subject ownership.         |
| `test-env-scrub-order-guard`       | It checks supported cases where environment cleanup removes an isolation value after setup.       |
| `test-spawns-are-isolated`         | It reports source patterns that may violate subprocess isolation.                                 |

The source scanner is advisory and has limited pattern recognition. A clean scan does not prove that subprocesses leave the checkout and user environment unchanged. Verify that behavior with isolated fixtures and appropriate assertions.
