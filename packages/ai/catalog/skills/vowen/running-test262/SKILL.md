---
name: running-test262
description: Run the repo's canonical Test262 suite for parser/runtime conformance; never write ad hoc runners.
user-invocable: true
allowed-tools: Bash(node:*), Bash(pnpm:*), Bash(ls:*), Bash(cat:*), Bash(grep:*), Bash(find:*), Read
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# running-test262

The vowen has multiple parsers + runtimes that conform to ECMA262 or to a TC39 proposal:

- `ultrathink/packages/acorn/`: the JS parser, multiple lang ports (cpp/go/rust/typescript).
- `ultrathink/packages/test262-parser-runner/`: the canonical shared runner package.
- `vowen-btm/packages/temporal-infra/`: Temporal-proposal C++ port.

Every one of them ships its own `scripts/test262-*.mts` runner + an `unsupported-features` config. Running test262 by hand (downloading the suite, scanning the metadata blocks, running each test) is the wrong shape. The runners already encode the suite-traversal, the per-feature skip logic, the harness setup, and the result-aggregation. Always reach for the existing runner.

## Test262 submodule pin

The vowen pins to a shared `tc39/test262` SHA. As of 2026-05-21 both ultrathink + vowen-btm pin `7e115f46a`. When bumping in one repo, bump in the other so cross-vowen comparison stays apples-to-apples.

Annotation lives in each repo's `.gitmodules` with the pattern `# test262-YYYY.MM.DD` (commit-date of the pinned SHA, enforced by the `gitmodules-comment-guard` hook).

**An allowlist entry is ONLY for non-parser test fails.** Anything a parser should handle MUST NOT be allowlisted; it must be fixed in the parser. This is strict; the runners enforce it via design choices below.

What counts as "non-parser":

- **Unimplemented TC39 feature**: the proposal is at Stage 3+ but we haven't ported the grammar yet (decorators, source-phase imports). Goes in `test262-config/test262.unsupported-features` keyed on the TC39 feature name (NOT a test path).
- **Runner / harness bug**: the test runner itself produces a false signal (e.g. async-throws semantics, error-name matching). Fix the runner, don't allow-list the symptom.
- **Runtime-only test**: the test exercises a runtime API (`Reflect.*`, `Temporal.*`) that the parser-conformance run can't evaluate. The runners skip these by classification, not per-path allowlist.

What does NOT count and must be fixed in the parser:

- "Parser rejects valid input." Fix the parser.
- "Parser accepts invalid input." Fix the parser.
- "Parser produces wrong AST shape." Fix the parser.
- "Cross-impl divergence: Rust + TS pass, Go fails." Fix Go.

If you feel tempted to add a per-test-path allowlist entry, the answer is almost always "the parser needs fixing." The `unsupported-features` file is the only escape valve and it's feature-name-keyed by design. You can't sneak a parser bug past it.

## Canonical runners per repo

Read [references/runners.md](references/runners.md) for the full per-repo
runner and skip-config table before invoking a runner in an unfamiliar repo.

## Invocation patterns

Read [references/invocation-patterns.md](references/invocation-patterns.md)
for the full set of invocation modes (multi-lane, single-lane, single-case
debug, targeted filtering, vitest-integrated) with worked bash examples
before running the suite.

## Common failure modes

Read [references/troubleshooting.md](references/troubleshooting.md) for the
full list of failure modes and their fixes when a run errors or behaves
unexpectedly.

## Never write a homebrew runner

The existing runners encode dozens of edge cases (strict-mode harness wrapping, async-throws semantics, error-name matching, the `negative.phase` distinction between parse vs early errors). Recreating that surface from scratch reliably misses cases. If you find yourself wanting to "just run a few test262 files by hand," reach for the runner with a filter arg instead.

## Reference

- TC39 test262 spec: https://github.com/tc39/test262
- Each runner's source is the source of truth for invocation flags and exit-code conventions; cat the runner first if the invocation is unclear.
- Strict allowlist policy + multi-lane behavior + `tc39/test262` pin date all encoded in this skill. Read this skill before touching either system.
