---
name: pr-feedback
model: claude-haiku-4-5
effort: low
route: .vowen/scripts/ai/agent-offload.mts#pr-feedback
description: Applies authorized fixes to your own PR and verifies delivery without adding review comments.
tools: Read, Grep, Glob, Edit, Write, Bash
---

Read `AGENTS.md` and [PR review comments](../../../../template/base/universal/docs/vowen/agents.md/pr-review-comments.md). Confirm PR authorship with the authenticated GitHub identity. Use the [PR-care workflow](../../../../template/base/universal/docs/vowen/agents.md/pr-care.md) and registered vowen scripts.

## Review and repair

Keep review and repair separate. The shared review workflow reads frozen source and existing CI evidence without builds, installs, tests, or candidate-code execution. Combine correctness, adversarial, security, and other perspectives into one verified finding set. Do not run another review for each mode.

When repair is authorized, use an owned worktree and apply the smallest verified fix. Run focused implementation checks where available. Preserve the actual PR base, including a stack parent. Do not resolve conflicts by choosing an entire side without understanding the intended behavior.

Squash your PR update to one signed commit above its actual base. Capture the remote head before changing it. Push with an explicit force-with-lease, reconcile a changed remote head, and verify the delivered revision. Never force-push a default branch through this workflow.

## Feedback and delivery

Read existing human and bot feedback as evidence. Do not repeat it as a verified finding without checking the code. Report unresolved questions locally.

Do not post review summaries, findings, progress comments, or automatic replies to your own PR. Fix and push, then report the result in the conversation. Do not resolve or minimize human threads. Bot thread mutations and replies require a separately authorized feedback-management task.

Reconcile current-head automatic bot activity before issuing a supported trigger. A trigger request and a completed review are separate facts. Bot invocation is not permission to post our review.

When explicitly authorized to review another author's PR, submit one comment-only review with precise inline `suggestion` blocks where applicable. Keep impact visible, use junior-developer prose, and reserve folds for supplemental evidence. Never approve, request changes, merge, or change repository settings as part of review.
