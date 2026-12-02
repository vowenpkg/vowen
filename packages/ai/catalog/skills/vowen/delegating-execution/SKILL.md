---
name: delegating-execution
description: Choose main-loop work or scoped delegation while preserving model choices and independent review.
user-invocable: true
argument-hint: '<task summary> [benign|security]'
allowed-tools: Bash(node:*), Read, Workflow, Write
model: claude-sonnet-5
effort: medium
metadata:
  internal: true
---

# Delegating execution

Apply [delegation policy](../../../../../../template/base/universal/docs/vowen/agents.md/delegating-execution.md) in the current context. The declared model is a default. Preserve explicit user choices.

1. Keep routine planning and coordination in the capable main agent. Reuse the existing plan and source map.
2. Use separate agents for independent work, isolated implementation, distinct permissions, or independent review.
3. Preserve requested model and effort pairs. Use `.vowen/scripts/lib/delegating-execution/route.mts` for default routes.
4. Give each implementation owner one feature, one owned worktree, exact files, a timebox, and done checks.
5. Assign one verification owner. Use registered runners and retain verification receipts for the exact source.
6. Return findings to the existing implementation owner. Use supported reassignment for a completed agent.
7. Keep security-sensitive review independent of the implementation author.

Write non-trivial plans under `.claude/plans/`. Include files, rules, owners, and verification. Update plans when evidence requires a change.

The saved workflow returns a main-owner brief by default. Use `delegate: true` only for an intended separate-agent cycle. Pass `planDocPath` to avoid another planner. The caller owns follow-up reassignment and verification.

Measure complete task outcomes, elapsed time, waiting, usage, and cost before claiming an improvement. Keep permission, ownership, and heavy-job controls intact.
