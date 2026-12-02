---
name: agent-ci
description: Reproduce GitHub Actions locally to validate workflow changes or failures.
user-invocable: true
allowed-tools: Bash(pnpm run ci:local:*), Bash(pnpm run ci:diagnose:*), Bash(pnpm run ci:fix:*), Bash(pnpm run fix:*), Read, Grep, Glob
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# agent-ci

Use Local CI to reproduce workflow failures through the repository scripts.
Run `pnpm run ci:local` for the configured workflow set.
Run `pnpm run ci:diagnose --workflow <path>` to capture a paused workflow and classify its failure.
Check the baseline and logs before attributing a failure to the current changes.

## Requirements

The repository installation must include the pinned `run-local-ci` dependency.
Docker must be running for container jobs.
macOS jobs require the configured VM tools on a supported host.
Skipped jobs require remote verification before the task is complete.
Use the existing credential scripts for workflow authentication.
Do not print tokens or change App permissions.

## Repair and retry

Run `pnpm run ci:fix --json` for registered repairs.
If the receipt reports a missing handler, report its check ID and source location.
Implementing that handler is a separate task with tests.
Do not edit source or construct shell repair sequences within this skill.

After a registered repair succeeds, run `pnpm run ci:diagnose --retry <runner>`.
Add `--from-step <number>` when a specific earlier step must repeat.
A successful local diagnostic does not establish remote CI success.

## Handoffs

Use [fix](../fix/SKILL.md) for repairs and exact-revision verification.
Use [pushing](../pushing/SKILL.md) for authorized delivery.
Read [reference.md](reference.md) for diagnostic results and local execution limits.
