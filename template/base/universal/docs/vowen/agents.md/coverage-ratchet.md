# The coverage ratchet is law

New features ship fully covered, and the gains they buy get LOCKED: the Cover
thresholds must track measured coverage, one-way, forever. Coverage work is a
treadmill against active development, and that is the intended shape - the
ratchet is what keeps the treadmill from sliding backward.

## The rule

- **A landed feature is a covered feature.** Tests land in the same change as
  the source they cover. `scripts-have-unit-tests` enforces the per-script
  floor; the scheduled coverage workflow reports aggregate percentages.
- **Measured gains lock within one cover run.** When a metric's measured value
  in the last cover run exceeds its committed `cover.thresholds` entry by more
  than the ratchet band (1.5 points),
  `check/coverage-thresholds-are-ratcheted.mts` fails and names the gap. The
  fix is its own `--fix`, which rewrites each stale threshold to
  `floor(measured) - 1` - the margin that absorbs local-vs-CI variance.
- **A threshold never moves down.** Same one-way discipline as
  `vowen-pins-are-never-lowered`: a genuine coverage regression is reported
  by the scheduled coverage workflow; lowering the bar is never the fix. The `--fix` writer
  refuses to produce a lower value.
- **Fail-open where there is nothing to ratchet.** No coverage summary on the
  tree (no cover run yet) or no configured coverage floors skips clean.

Cumulative executable coverage sums covered and total units across enabled languages.
Go measures statements; JavaScript, Rust, and C++ measure lines.
Reports retain each component numerator, denominator, and unit.
`cover.cumulativeCoverageThreshold` enforces that weighted percentage on complete runs and follows the same ratchet.
JavaScript metric floors remain separate from cumulative executable coverage. Type coverage remains separate from executable coverage.
Scoped runs report partial results and do not publish cumulative measurements.

## Why

The margin between measured coverage and the committed threshold is the budget
an uncovered change can silently spend. A twelve-wave campaign raised the
vowen from 77% to 93% functions, and every point of it was ratchet-locked
by hand at each crossing - until a concurrent feature burst added enough
uncovered source in one afternoon to claw back nearly a point before any gate
noticed. Manual ratcheting is a habit; this check makes it a law, so covered
features raise the bar automatically and uncovered ones show up as visible
margin loss the moment the next cover run reports.

## Enforcement

Coverage-dependent test registrations and expected failures need a nearby
`// test-exclusion: <specific reason and how to recheck>` comment. The
`coverage-exclusions-are-documented` release check detects these patterns,
including conditional aliases such as `coverage ? describe.skip : describe`.
It does not evaluate arbitrary test code. The collection checks still own
which files each command runs.

Keep expected failures executable with Vitest's `fails` option. Vitest fails
an unexpected pass; remove the expectation after confirming the fix. Never
replace an expected failure with a skip to silence that signal.

- `.vowen/scripts/check/coverage-thresholds-are-ratcheted.mts` - registered in
  the check registry, `--fix` self-heals, fail-open on missing artifacts.
- The scheduled coverage workflow (`pnpm run cover`, then
  `pnpm run check --category=coverage`) - reports measured coverage and
  threshold drift outside required delivery gates.
- `scripts/repo/check/scripts-have-unit-tests.mts` - the per-script existence
  floor with its grandfather baseline.
