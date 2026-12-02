# Reviewing an existing slow suite

## Establish comparable measurements

Record the checkout revision, command, Node and `vitest` versions, test inventory,
worker settings, coverage mode, cache state, and concurrent load. Run through
the vowen scripts. Keep budgets, lane membership, and coverage scope fixed.

<details><summary><b>Upstream guidance, profiling caveats, and phase interpretation</b></summary>

Read the [`vitest` performance guide](https://vitest.dev/guide/improving-performance)
and [profiling guide](https://vitest.dev/guide/profiling-test-performance).
The documentation reviewed on 2026-09-08 describes `vitest` 5. Check installed
types and implementation before using an option from the current site.

The upstream guidance suggests these investigations:

- Phase percentages aggregate tracked work across workers. They are not
  percentages of elapsed wall time. Inspect projects separately.
- `environment`, `setup`, `import`, `transform`, and `worker` identify different
  costs. Large test-body cost needs changes to tests or exercised code.
- `fsModuleCache` can help repeated transforms. Compare cold and warm runs.
- `test.dir` can reduce discovery work. Verify the complete file inventory.
- Pools and isolation change execution semantics. Measure candidate settings
  only after checking compatibility and state cleanup.
- Node compile caching affects precise V8 coverage. Preserve its disabled
  state during V8 coverage, including spawned children.

For expensive imports, inspect `experimental.importDurations.print` and specific
package entry points before trying `deps.optimizer`. For coverage reporting,
`DEBUG=vitest:coverage` can expose conversion and uncovered-file work. Confirm
the vowen wrapper forwards the option or environment variable and emits the
expected diagnostics. An accepted command alone does not prove activation.

Root profiling settings may not reach independently configured projects, such
as inline projects with `extends: false`. Use the profiling helper's
`--vitest-workers` preload and confirm the expected worker profile files exist
before interpreting the results.

Do not multiply per-call timing by call count and label it suite wall time.
Concurrent phase totals overlap. Measure elapsed time through coverage reporting:
the final test can finish well before uncovered-source processing and report output.

</details>

## Assess a passing command

Use the [headroom assessment](../../../../../../template/base/universal/docs/vowen/testing/performance.md#check-measured-budget-headroom)
when comparable measurements suggest the next run may exceed its budget.
Collect at least ten successful, complete timing-only runs. Keep ordinary
coverage settings and compare the scope governed by the budget.

`pnpm run check:test-budget-headroom` consumes the saved report and an explicit
budget. It requires clean source identities that
match before and after collection. A `measured-risk` result calls for runtime
reduction. `insufficient-evidence` requires resolving the evidence gap before
claiming statistical headroom. Follow the main guide for the prediction formula
and its independence, stability, and normality assumptions.

The helper reports sample `standardDeviationMs` from at least two successful
unprofiled runs. Policy decisions require at least ten. One run cannot establish
standard deviation. Gates keep their existing limits and do not trigger extra
profiling or repeated runs automatically.

## Capture V8 profiles

Run `pnpm run test:profile`, backed by `.vowen/scripts/test/profile.mts`.
Pass the existing test command as a JSON array. These commands compare ordinary
timing, then capture CPU profiles with the same lane and test inventory:

```sh
pnpm run test:profile --timing-only --runs 3 --command='["node",".vowen/scripts/test.mts","--lane","fast"]'
pnpm run test:profile --vitest-workers --command='["node",".vowen/scripts/test.mts","--lane","fast"]'
```

<details><summary><b>Profile outputs, worker preloads, and report fields</b></summary>

The helper uses Node's built-in CPU profiler and preserves the supplied command's
settings. A leading `node` resolves to the helper's Node executable. Use `--cwd`
for a repository with its own launcher. The
[performance guide](../../../../../../template/base/universal/docs/vowen/testing/performance.md#profile-a-repository-with-its-own-runner)
has complete examples, including a repository-owned coverage runner.

Reports and profiles go into a fresh directory under `os.tmpdir()` by default.
Use `--output-dir` to choose its parent. `report.json` records requested and
executed arguments separately, source state before and after collection, each run's
elapsed time and exit status, the timing range, worker evidence, and sampled
hotspots. Each run retains stdout and stderr in `run.log`, exposed as `logPath`.
The source snapshots mark dirty or unknown input states as incomplete.
Repeated runs stop on the first failure. The helper returns that failure even
when profile capture fails.
Timing reports remain diagnostic and have `gateEvidence: false`.

Capture the runner process and the relevant test workers. Runner profiles
explain discovery and transforms. Worker profiles explain setup, imports, and
test execution. `--vitest-workers` creates a temporary `.mts` preload that exposes
CPU flags through `process.execArgv`. `vitest` 5 retains these flags for each
project, including projects with `extends: false`. The helper preserves command
arguments and project configuration. Use it with the coverage measurement mode:

```sh
pnpm run test:profile --vitest-workers --command='["node",".vowen/scripts/cover/run.mts","--measure","--lane","fast"]'
```

The report records the added preload as `profilingPreload` and environment
options as `profilingNodeOptions`. Wrappers must preserve `NODE_OPTIONS`.
Inspect `vitestWorkerProfiles` and sampled test files for every selected project.
The generic `workerProfiles` count also includes calibration threads.
`--vitest-workers` requires worker source evidence from `vitest`, recorded
as `vitestWorkerEvidence` in each profile.
A launcher profile and a worker count do not prove complete test capture. Hotspot durations
describe sampled self time per process or thread, which can overlap across workers.
Keep the same test inventory, pool, worker count, and coverage mode in the
baseline and candidate runs.

Store profiles in an ignored cache or owned temporary directory. Record the
command, revision, runtime version, profile paths, and elapsed time beside
the hotspot summary. Compare CPU samples with wall time and subprocess
durations: waiting on I/O or timers can consume wall time without CPU work.
Preserve baseline and candidate profiles. A profiled diagnostic run does not
establish that the ordinary test-budget gate passes.

</details>

## Measure completion when the gate stops early

Use the explicit diagnostic when the installed vowen runner supports it:

```sh
pnpm run cover --measure --lane fast
```

This runs the selected JavaScript instrumented suites to completion. Its report
marks `measurement: true`, `gateEvidence: false`, and
`thresholdsEvaluated: false`. An over-budget result still returns a failing exit.
Read the report's excluded phases before describing the duration: native/type
coverage, child-profile conversion, and aggregate work may be excluded.

Keep these artifacts separate from gate reports and coverage badges. Repeat the
ordinary budgeted command to establish a gate result after the optimization.
Measure selected files for diagnosis, then retain the full lane result as the
evidence for a claim about the full lane.

## Remove repeated work

Rank observed subprocesses and fixture setup beside test durations. Search for
`spawn`, `exec`, Git fixture builders, worktree creation, sleeps, and teardown
retries, counting actual invocations rather than text matches alone.

<details><summary><b>Caching, shared Git seeds, and isolation rules</b></summary>

Count actual invocations with a call-through spy or profiler; text
matches alone miss helper calls and loop multiplicity.

Compute the changed-file set once per invocation and reuse it across checks
that use the same Git state. Read and parse stable files once within the owning
suite. Invalidate cached results when a test changes an input.

For each expensive case, identify the contract that requires its entry point:

- Move policy matrices to existing exported functions. Keep real CLI cases
  for distinct process contracts and preserve their assertions.
- Seed Git history and a local origin once per file. Reuse them for read-only
  cases and copy into unique scratch roots for cases that change refs or files.
- Give mutating cases private bare origins too. A copied repository must not
  push into the shared seed or depend on a worktree pointer back to it.
- Preserve the required commit graph, identities, hooks, ignored files, and
  remote behavior. Rebase fixture remote URLs to the test's private origin.
- Keep seed cleanup in `afterAll` and copy cleanup per test. Shared seeds must
  survive automatic per-test temporary-directory cleanup.
- Inspect cleanup retries before replacing fixture architecture. Use an owned
  regular-file parent for an invalid-directory fixture; special filesystems can
  produce different errors or delays across platforms.

Sharing setup requires independent mutable state. Preserve file isolation when
tests use process-global state, native addons, signal handling, or module mocks.
Check the repo's existing explicit configuration before trying upstream defaults.

</details>

## Verify the change

Run the same focused cases before and after. Compare subprocess counts as well
as elapsed time. Alternate candidate and control runs under comparable load;
report cold and warm results separately when caching changes.

For configuration or provider experiments, compare selected files, test counts,
coverage file keys, statement/function/branch maps, and counters. Preserve all
source inclusion rules, thresholds, isolation contracts, and child coverage.
An apparent gain caused by omitted work is a failed experiment.

Record the command, case counts, timing range, process-count change, and rejected
experiments. Attribute another actor's timing until you reproduce it.

## Temporary coverage allowances

After measuring and reducing coverage cost, record a temporary lane allowance
with `pnpm run cover:allowance fast --max-ms 90000 --reason "Measured coverage takes 72 seconds"`.
The command updates `cover.budgetAllowances` in the existing repository config.
Commit that config change for review.

An allowance lasts one calendar month by default. Month-end dates clamp to the
last day of the next month. It expires at 00:00 UTC on its `expires` date.
An expired or malformed allowance fails before coverage starts. Renew it
explicitly with a new measurement and reason, or remove it with
`pnpm run cover:allowance fast --remove`.

Use `pnpm run test:balance fast` or `pnpm run cover:balance fast` for one V8-profiled repair pass. These commands only measure and report.

Use `pnpm run test:fix fast` or `pnpm run cover:fix fast` for a bounded repair and verification pass. These commands preserve the existing budgets. Use allowance commands only with explicit authorization. Assertion failures and incomplete measurements remain failures.

The permanent lane target and plain-test limit stay unchanged. Coverage shares
the temporary limit across projects and languages. The run-wide deadline still
applies. Reports retain the target, effective limit, and allowance dates.
