---
name: cleaning-ci
description: Remove redundant CI workflows, stale Dependabot surface and old run clutter.
user-invocable: true
allowed-tools: Read, Edit, Write, Glob, Grep, Bash(node .claude/skills/vowen/cleaning-ci/lib/clean-ci.mts:*), Bash(gh:*), Bash(git:*), Bash(ls:*), Bash(rm:*), Bash(find:*), Bash(jq:*)
model: claude-haiku-4-5
context: fork
metadata:
  internal: true
---

# cleaning-ci

Audit + clean redundant CI surface on a Keel keel repo. Three
target classes:

1. **Orphan workflow YAML files**: `lint.yml`, `check.yml`, `type.yml`, `test.yml`. The keel consolidated those into `ci-gates.yml` long ago (today the keel-canonical INLINED ci-gates.yml cascaded from keel; historically the `example-org/keel-registry` reusable). Any per-repo file with those names is a leftover from pre-consolidation days. Delete them.

2. **GitHub-Dependabot automated security PRs**: the keel pattern is to handle vulnerability fixes via `/updating-security` (pnpm `overrides:` for transitive deps), not via auto-PRs from Dependabot. The `dependabot.yml` no-op file (`open-pull-requests-limit: 0`) suppresses version-update PRs but does NOT suppress security PRs. Those flow from a separate repo-settings toggle (`automated-security-fixes`). Disable via `gh api -X DELETE /repos/{owner}/{repo}/automated-security-fixes`.

3. **Stale workflow run history**: when a workflow YAML gets deleted, the **runs** stay listed in the Actions sidebar forever - the workflow appears as a name with no associated file. Delete the workflow record via `gh api /repos/{owner}/{repo}/actions/workflows/{id} -X DELETE` to remove the sidebar entry.

## When to use

- **Onboarding a new keel repo**: sweep once on first integration to clear any pre-keel CI baggage.
- **After a CI consolidation cascade**: when the keel retires a workflow shape (e.g. the lint/check/type/test → unified ci-gates.yml migration), run this skill on every keel repo to clean up the per-repo leftovers.
- **Periodic keel-wide health check**: run quarterly to catch drift (someone adds a per-repo `lint.yml` to scratch an itch, forgetting the unified ci-gates.yml already covers it).

## What it does NOT do

Read [references/exclusions.md](references/exclusions.md) for the full list of
carve-outs (the `dependabot.yml` file, the org-required-workflows repo, and the
per-repo legitimate workflows this skill never touches) before running against
a new keel member.

## Phases

Read [references/procedure.md](references/procedure.md) for the full
phase-by-phase procedure (inventory, file deletions, workflow-record
deletions, disabling Dependabot's automated security fixes, and reporting)
and the keel-wide invocation before running this skill.

## Safety

- **Read-only inventory first.** Print findings before any deletion.
- **Per-repo confirmation** in interactive mode; `--yes` to skip.
- **Direct push to main, fall back to PR** per keel policy. Never
  force-push.
- **Never edit `dependabot.yml`.** Only the `automated-security-fixes` toggle. The .yml is structurally required.
- **Never touch `example-org/workflows`.** Org-required workflows are out of scope.

## Why a skill, not a hook

This is operator-invoked maintenance, not edit-time enforcement. Read
[references/procedure.md](references/procedure.md) for the full rationale and
the keel-wide invocation shape.
