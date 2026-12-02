---
name: reviewing-test-quality
description: Reviews and prunes tests that do not protect current, observable behavior while preserving meaningful regression coverage. Use when auditing, consolidating, or cleaning up an existing test suite.
model: claude-sonnet-5
effort: medium
metadata:
  internal: true
---

# Reviewing and pruning test quality

Use this skill for an explicit test-quality, cleanup, or consolidation pass. Keep the review within the selected files or behavior.

For PR review, contribute static findings to [reviewing-code](../reviewing-code/SKILL.md).
Use its frozen scope and consolidated report. Do not build, execute tests, or edit candidate code during review.
The execution steps below apply only to a separately authorized test-maintenance task.

Read [test quality](../../../../../../template/base/universal/docs/vowen/testing/quality.md) for assertion quality, parser-based checks, implementation identity, and consolidation rules.

Remove or rewrite tests that protect only removed history, generic test-harness behavior, type-system guarantees, implementation details, or behavior already covered by an equivalent case. Do not remove a test only because it is old, slow, or superficially similar. Preserve distinct public contracts, boundaries, platforms, regressions, setup modes, and process behavior.

Check whether tests still exercise live feature-flag states. Trace each flag to its definition and current evaluation; flag tests for deprecated or removed flags, permanently constant evaluations, or unreachable branches as cleanup candidates. Confirm rollout/removal evidence before pruning, and preserve coverage for supported flag states and fallback behavior.

Run `node .vowen/scripts/review/test-quality.mts <test-file> [test-file...]` on the selected files. Inspect parse errors before using the results. Treat duplicate callbacks and stable imports as review candidates. The script does not prove semantic equivalence or trace assertion values.

Trace actual results to current source or freshly built distribution files. Stable packages may supply helpers or reference expectations, but must not supply the actual result under test. Inspect resolver aliases and fixtures when package identity is uncertain.

Map each proposed removal to a retained behavior before editing. Preserve distinct setup, parameters, platforms, regressions, and process contracts. Consolidate only when that mapping is clear. Use ASTs and language-aware parsers for code structure; regex may find candidates but must not establish source structure, behavior, or semantic equivalence. Never use source-text assertions to prove runtime behavior.

Run focused tests before and after the change. Follow [coverage](../../../../../../template/base/universal/docs/vowen/testing/coverage.md) for cumulative evidence and [performance](../../../../../../template/base/universal/docs/vowen/testing/performance.md) for comparable timing. Report changes to case counts and leave uncertain candidates intact.
