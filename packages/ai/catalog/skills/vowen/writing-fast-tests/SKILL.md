---
name: writing-fast-tests
description: 'Write fast tests and diagnose slow suites using measured costs and independent fixtures.'
model: claude-haiku-4-5
effort: low
metadata:
  internal: true
---

# writing-fast-tests

Reduce repeated work while preserving test cases, coverage, and process contracts.
Vowen lane budgets come from `.vowen/scripts/constants/test-budget.mts`.
Classify tests by the behavior they exercise. Investigate a timeout before
changing lane membership.

## Choose the entry point

- Call the exported decision function for policy and parser cases. Mock I/O
  boundaries while exercising the real decision logic.
- Keep process tests for argv, exit codes, stdio, signals, and environment
  behavior. Retain each distinct process contract when consolidating cases.
- Build expensive fixtures once. Share immutable fixtures and give each mutating
  test an independent copy and cleanup boundary.
- Keep temporary paths, ports, Git state, and subprocess environments private
  to each test. Pass `cwd` explicitly and preserve the Git environment guard.
- Use deterministic timers and mocked network boundaries where the contract
  permits them. Preserve real timing and transport tests when those are the
  behavior under test.

For assertion and placement rules, read
[`test-layout`](../../../../../../template/base/universal/docs/vowen/agents.md/test-layout.md).
For a historical comparison of process and direct calls, read
[measured-spawn-cost](references/measured-spawn-cost.md).

## Diagnose existing suites

Assess a passing command when its budget may be unreliable. Follow the
[headroom assessment](../../../../../../template/base/universal/docs/vowen/testing/performance.md#check-measured-budget-headroom)
and run `pnpm run check:test-budget-headroom` with at least ten comparable,
successful, unprofiled timing samples.

<details><summary><b>Budget recovery procedure and comparison rules</b></summary>

A `measured-risk` result calls for
optimization even when the latest gate passed. Preserve the existing deadline
and review the prediction assumptions. Missing evidence cannot establish headroom.

When a Node test lane exceeds its budget, follow the
[budget recovery runbook](../../../../../../template/base/universal/docs/vowen/testing/performance.md#recover-an-exceeded-budget).
Use `pnpm run test:profile`, backed by `.vowen/scripts/test/profile.mts`, to
measure the existing command and capture runner and worker profiles. Preserve
its lane, coverage, isolation, and deadline settings.

1. Record the failed command and compare unchanged runs with `--timing-only --runs 3`.
2. Profile that command through `--command` JSON argv. Use `--vitest-workers`
   to expose CPU flags through a temporary preload for each `vitest` project.
   Inspect `vitestWorkerProfiles` and sampled test files in `report.json`.
   Calibration threads count as generic workers and cannot prove test capture.
3. Rank sampled hotspots, subprocess calls, file reads, fixture setup, and cleanup.
   Batch stable reads and compute changed-file work once per unchanged Git state.
4. Change the measured expensive work and run affected tests. Preserve distinct
   assertions and process contracts when consolidating tests.
5. Repeat timing-only measurements, then run the ordinary test and coverage
   gates. Record remaining failures and before and after measurements.

Read [reviewing-slow-suites](references/reviewing-slow-suites.md) before changing
fixtures, worker settings, isolation, or coverage configuration. It covers the
[`vitest` performance guide](https://vitest.dev/guide/improving-performance),
version checks, phase measurements, and completion diagnostics.

Keep the same test inventory and coverage denominator when comparing runs.
Treat pool changes and shared isolation as experiments requiring evidence that
shared state remains safe. Preserve network guards, HOME/Git protection, and child coverage.

Finish with focused correctness checks and comparable before/after timing.
Record remaining gate failures explicitly. A completion measurement cannot
establish that the budgeted gate passed.

</details>
