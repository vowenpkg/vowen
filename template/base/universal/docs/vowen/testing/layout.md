# Test layout

Use `test/vowen/` for tests of vowen-owned subjects and `test/repo/` for tests of repository-owned subjects. The distribution manifest determines which files ship to members. The [test ownership rules](../agents.md/test-layout.md) define both boundaries.

## Choose a directory

Use the following directories when the repository needs them. A small suite does not need every directory.

| Directory      | Purpose                                                                                                                                      |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `common/`      | This directory holds helpers used by several suites. Existing vowen tooling uses `_shared/` for this purpose.                                |
| `unit/`        | These tests check focused behavior with controlled dependencies in the current process.                                                      |
| `integration/` | These tests check interactions between components, files, subprocesses, or packages.                                                         |
| `e2e/`         | These tests exercise a complete user flow through a CLI, browser, installed package, or release artifact.                                    |
| `isolated/`    | These tests require a separate process or runner configuration. Use this directory when the repository defines that tier.                    |
| `fixture/`     | This directory holds test inputs and expected outputs owned by one test lane.                                                                |
| `fuzz/`        | These tests use generated inputs to find failures. Follow the [fuzzing practices](../fuzzing/practices.md) and keep small regression inputs. |
| `scripts/`     | This directory holds test setup and execution helpers.                                                                                       |

Tests preserve the complete subject directory hierarchy after `src/`, `.vowen/scripts/`, or `scripts/repo/`:

| Subject                            | Test                                                       |
| ---------------------------------- | ---------------------------------------------------------- |
| `src/path/to/thing.mts`            | `test/repo/{unit,integration,e2e}/path/to/thing.test.mts`  |
| `.vowen/scripts/path/to/thing.mts` | `test/vowen/{unit,integration,e2e}/path/to/thing.test.mts` |
| `scripts/repo/path/to/thing.mts`   | `test/repo/{unit,integration,e2e}/path/to/thing.test.mts`  |

Test filenames are flexible. Use the module name, a module name with a behavior suffix, or a descriptive behavior name. For example, `.vowen/scripts/github/admin/push/run.mts` can have `test/vowen/unit/github/admin/push/run.test.mts`, `run-conflicts.test.mts`, or `conflict-recovery.test.mts`. Keep all three in the same source-relative directory.

Unlike tests, [path helpers](../agents.md/path-hygiene.md#paths-and-tests) may group shared definitions at a common owning domain or add grouping directories.

Use `tests-are-mirror-named --paths <test-path>` to check a specific mapping. Diagnostics retain every candidate when the test's subject is ambiguous. Resolve that ambiguity before choosing its path. Keep helpers used by only one suite beside that suite.

Put lane-owned fixtures at `test/<owner>/<lane>/fixture/<subject>`. For example, use `test/repo/integration/fixture/selector.mts` for a repository integration helper and `test/vowen/integration/fixture/selector.mts` for the equivalent vowen-owned helper. Put a fixture used by several lanes at `test/<owner>/common/fixture/<subject>` so one lane does not import from another lane.

For example, Vowen tests its canonical naming helpers under `test/vowen/unit/naming/`. These root test files remain Vowen validation assets unless the distribution manifest selects them. Their imports reach the canonical sources under `template/base/universal/`.

A directory name does not create process isolation. Configure workers according to the resources each test changes. Shared helpers do not form a separate test tier. Keep fixture data outside test discovery.

Document the repository's suites, commands, and time budgets in `docs/repo/testing/`. Follow the [testing practices](practices.md) when writing assertions and choosing fixtures.

Every authored source and repository script needs a unit test at its mirrored path: `src/example.mts` → `test/src/example.test.mts`, `scripts/example.mts` → `test/scripts/example.test.mts`. Export behavior-bearing helpers and the types needed by those tests. Integration and E2E suites supplement the unit tests. Type-only modules have no executable runtime coverage; validate their contracts with type checks instead of inventing runtime hits.
