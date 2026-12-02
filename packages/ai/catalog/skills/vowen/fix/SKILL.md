---
name: fix
description: Repair CI through registered scripts and verify the exact delivered revision.
user-invocable: true
allowed-tools: Bash(pnpm run ci:fix:*), Bash(pnpm run fix:*), Read, Grep, Glob
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# fix

Run `pnpm run ci:fix --json` from the repository root.
Run `pnpm install --frozen-lockfile` first. The dry run also requires installed workspace dependencies.
Add `--deliver` when the task authorizes committing and pushing repairs.
Use `--branch <branch>` to select an explicit delivery branch.
Use `--dry-run` to inspect the repair plan before execution.

The registered scripts own repair, verification, delivery, and remote monitoring.
Read the structured receipt and report the failed check, handler, and source location.
A missing handler requires a separate implementation task with tests before repair can resume.
Do not edit source, change baselines, or construct shell repair sequences within this skill.
Do not change either App's permissions.

Report success only when the receipt verifies the exact delivered SHA and required CI jobs.
A local pass or successful push does not establish remote success.
Use [agent-ci](../agent-ci/SKILL.md) for workflow diagnostics when a failure needs local container reproduction.
