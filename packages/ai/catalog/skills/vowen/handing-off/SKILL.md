---
name: handing-off
description: Write a compact handoff so another agent or human can continue the work without replaying context.
user-invocable: true
argument-hint: 'What will the next session focus on?'
allowed-tools: Read, Edit, Write, Bash(node .vowen/scripts/write-handoff.mts:*), Bash(node .vowen/scripts/consolidate/reports.mts:*)
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# handing-off

Use [writing-handoffs](../writing-handoffs/SKILL.md) to create or update the handoff
with `.vowen/scripts/write-handoff.mts`. That skill owns the file location, naming,
required sections, and absolute-path report.

Pass the requested focus and current task state to that workflow. Preserve verified
results, remaining work, concurrent actors, and the next action.
Complete the document and report its absolute path.

After reporting the completed handoff, stop work on that task and its declared
scope. Do not edit, verify, commit, push, or continue it unless the user
explicitly reassigns it. Keep unrelated work moving in its own scope.
