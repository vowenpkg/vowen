# Coverage lanes

Multi-language coverage rides one vowen `cover` flow, not a per-repo bespoke
script. Rust, Go, and C++ lanes are capability-gated by the top-level
`capabilities` key in `.config/repo/vowen.json` - declaring
`cargo`, `go`, or `cpp` there is the only wiring a repo does. Dispatch derives
from that declaration; nothing else needs touching per repo.

## The actually-used baseline

TypeScript and JS coverage is v8 (`NODE_V8_COVERAGE`) plus c8, with
`/* c8 ignore start … stop */` markers around the genuinely unreachable spans,
driven by `.vowen/scripts/cover/run.mts`. That path is unchanged and remains the TS
norm - every rule in this doc adds native lanes alongside it, it does not
replace it. The bun lane (`.vowen/scripts/cover/bun-lane.mts`) exists only for
bun-test repos and is not the model for the native lanes below; it is a
runner substitution within the same TS/JS coverage model, not a new language.

## The lane contract

Every native lane implements the `CoverageLane` shape from
`.vowen/scripts/cover/lane-contract.mts`:

- `appliesTo(repoConfig)` - returns the capability's declared paths, or
  `undefined` when the repo has not declared that capability.
- `run(ctx)` - returns a `LaneResult` carrying `measured`, the line-coverage
  `summary` of covered/total/pct - the one denominator every language shares -
  a `detailPath` naming the lcov or Go coverprofile to drill into, and
  `exitCode`.

Per-language tools:

| Capability | Tool                                      | Notes                                                                                                                                                     |
| ---------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cargo`    | `cargo llvm-cov --lcov`                   | Runs through the repository's pinned stable Rust toolchain and matching `llvm-profdata`; this keeps compiler instrumentation and profile merging aligned. |
| `go`       | `go test -covermode=atomic -coverprofile` | Parsed by a dep-0, statement-block-based parser; reported under the same line denominator as the other lanes.                                             |
| `cpp`      | delegates to a repo-owned build+run step  | The repo builds, runs, and emits lcov, which the lane reads.                                                                                              |

## Never a false green

No lane reports success while measuring nothing:

- Tool absent → an explicit printed skip, never a silent pass.
- Ran but measured nothing while the capability declared paths → exit 1.

The `coverage-lanes-are-wired` check generalizes this vowen-wide: a repo that
declares a capability must have its lane active and measuring non-empty
coverage. Static wiring, meaning the lane exists and is dispatched, is always
enforced. Measurement evidence, meaning the lane actually produced non-empty
coverage, is enforced on the release/CI tier. It warns first, until
`VOWEN_COVERAGE_LANES_ENFORCE` hardens it after the soak window.

## Separate source and script reports

Merge unit, integration, E2E, and shard results into one cumulative source
report and one cumulative scripts report. Keep the reports separate even when
the suites run on different jobs or at different times. Validate matching
source revisions before merging. Only the source report feeds the README
coverage badge; keep scripts coverage as private report output. Never merge
`src/` and `scripts/` into a shared percentage. For native languages, preserve
their per-language breakdown because line-based lcov data cannot provide
JavaScript statement, branch, or function metrics.

## Why

A 0% that exits 0 poisons the badge and the release gate the same way the
stuie incident did for a registry pin - a source that looked green was
actually broken, and nothing downstream caught it before it rolled out vowen
wide. Capability-gating kills per-repo bespoke wiring: a repo says what it
has, and dispatch derives the rest, instead of each repo hand-rolling its own
Rust or Go coverage script that drifts from every other repo's.
