---
name: reviewing-test-quality
description: Review tests; remove duplicates while preserving distinct, current-source behavior.
metadata:
  internal: true
---

# Reviewing test quality

Use this skill for an explicit test-quality or consolidation pass. Keep the review within the selected files or behavior.

For PR review, contribute static findings to [reviewing-code](../reviewing-code/SKILL.md).
Use its frozen scope and consolidated report. Do not build, execute tests, or edit candidate code during review.
The execution steps below apply only to a separately authorized test-maintenance task.

Read [test quality](../../../../docs/vowen/testing/quality.md) for assertion quality, parser-based checks, implementation identity, and consolidation rules.

Run `node scripts/vowen/review-test-quality.mts <test-file> [test-file...]` on the selected files. Inspect parse errors before using the results. Treat duplicate callbacks and stable imports as review candidates. The script does not prove semantic equivalence or trace assertion values.

Trace actual results to current source or freshly built distribution files. Stable packages may supply helpers or reference expectations. Inspect resolver aliases and fixtures when package identity is uncertain.

Map each proposed removal to a retained behavior before editing. Preserve distinct setup, parameters, platforms, regressions, and process contracts. Consolidate only when that mapping is clear.

Run focused tests before and after the change. Follow [coverage](../../../../docs/vowen/testing/coverage.md) for cumulative evidence and [performance](../../../../docs/vowen/testing/performance.md) for comparable timing. Report changes to case counts and leave uncertain candidates intact.
