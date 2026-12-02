# Testing practices

Test the behavior that callers depend on. Check returned values, exit codes, structured output, and state changes. A test that copies the production algorithm can repeat the same defect and still pass.

## Test stable behavior

Use the [test quality guidance](quality.md) when reviewing assertions, checking code structure with parsers, or consolidating cases.

Do not test wording in Markdown files or source code, including generated output. Test behavior, structured data, or parsed syntax. A stable section title or similar structural marker requires a local allowance comment that explains its contract. Follow the [wording rule](quality.md#do-not-test-document-or-source-wording). Keep regression cases for behavior changes, even when the coverage percentage stays the same.

Use the [test layout](layout.md) to place suites and helpers. Follow the [isolation practices](isolation.md) for tests that change files, environment variables, or process state.

Use the [fuzzing practices](../fuzzing/practices.md) for generated inputs, independent checks, saved corpora, and reproducible failures. Keep minimized findings as focused regression tests.

## Control external dependencies

Use local fixtures or controlled local servers for network behavior. Block unexpected external connections so a missing mock fails the test. Dependency installation and pinned upstream checkout setup happen separately from test execution. The [network rules](../agents.md/no-live-network-in-tests.md) describe the required controls.

## Compare a regression test across revisions

Run the upstream test by its exact name in each committed snapshot, using the
same pinned toolchain and dependencies. Check that the test actually ran. A
missing test, failed build, or timeout leaves the comparison inconclusive.
When the test was added with a fix, apply the test alone to the earlier
snapshot so both revisions exercise the same assertion. Use an unchanged
passing case as a control.

Prefer the upstream test command over extracting or copying implementation
helpers. Keep the assertion with the project it tests and use the same
comparison runner across projects.

For Cargo, use the package and test target with `--locked --offline`, then
pass the fully qualified test name and `--exact`. Confirm the result reports
one executed test. When the test fails, match the specific assertion that
defines the regression before recording a finding.

## Keep the full command within its budget

Follow the [test performance guidance](performance.md) when profiling the runner or changing its configuration.

A suite's elapsed time includes startup, builds, test discovery, execution, and reporting. A timeout on one test does not limit the whole command. It may also fail to interrupt code that blocks the current process.

Use the repository's test entry points. If a fast suite exceeds its budget, inspect startup and fixture costs. Move a test to another tier only when that tier fits its resource needs and remains part of CI.

## Check coverage data before trusting the percentage

Follow the [coverage guidance](coverage.md) for cumulative reports, thresholds, testable methods, mocks, environment helpers, and justified exceptions.

Coverage shows which code ran. It does not prove that the behavior is correct. Verify that required modules appear in the report and follow the [coverage rules](../agents.md/coverage-ratchet.md).

Normalize recorded source locations before merging coverage reports. For example, JSON turns an infinite end-column value into `null`. Merging the original and serialized forms without normalization can count one statement twice. The shared `.vowen/scripts/util/coverage-normalize.mts` helper handles this conversion. Check that repeated merges produce the same result and leave their inputs unchanged.

A cached successful type check also needs validation. A declaration-only change must invalidate any earlier result that depended on it. Test a successful check, a declaration change that should fail, and a restored declaration that should pass. Keep compiler versions and reproductions in the repository's testing documents.
