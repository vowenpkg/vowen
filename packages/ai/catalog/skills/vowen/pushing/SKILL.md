---
name: pushing
description: Deliver signed changes through an admin push or contributor PR and report the remote receipt.
user-invocable: true
allowed-tools: Bash(node:*), Bash(git:*), Bash(gh:*), Bash(pnpm run git:commit:*), Bash(pnpm run github:admin:push:*)
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# pushing

Verify the authenticated account's admin permission on the actual origin push destination. For a verified admin, run `pnpm run github:admin:push`. No bypass phrase or additional confirmation is required. Resolve the branch name from Git.

Push with existing protections first. A push request alone does not authorize custom-property changes. After a confirmed rejection, show the blocker, proposed exemption, and restoration step. Require `Allow custom-property exemption bypass` from the operator. Pass the exact phrase in `VOWEN_CUSTOM_PROPERTY_EXEMPTION_APPROVAL` for one approved invocation; never persist it. Honor approval already supplied for that operation.

The command verifies live repository admin permission, the default-branch PR ruleset, its admin bypass, and the exact push destination. It leaves custom properties unchanged by default. With explicit exemption approval, it selects applicable enterprise exemptions, saves their original values, verifies the changes, and restores them after the attempt. The command blocks another admin operation while recovery or delivery remains unresolved.

The landing hooks use this policy. `auto-land-on-edit` and `auto-land-on-stop` create local commits. `auto-push-on-stop` detects admin permission and runs the registered command with the captured source SHA. It keeps at most one pending CI reminder per branch; a later push replaces the earlier SHA. Permission routing caches expire after five minutes and identify both the account and push destination.

Repair commands follow the [shared command contract](../../../../../../template/base/universal/docs/vowen/agents.md/script-aggregation.md).

For an authorized browser fallback that requires operator verification, follow
the [attended browser preflight](../../../../../../template/base/universal/docs/vowen/workflows/chrome-mcp-sessions.md#attended-browser-preflight).
Check the controlled profile and actual launch mode first, then verify the
specific headed window and prompt are visible before asking the operator to act.

## Local delivery

From a topic worktree, run `pnpm run git:commit --message "fix(scope): description" <files...>`.
List individual changed files. The command captures the candidate, creates a signed commit, and routes delivery by verified permissions.
Use `--pr` for an explicit PR route and `--target-repo owner/repo` for a fork's upstream base.
After interruption, use `pnpm run git:commit --resume <id>`; preserve the recorded candidate and inspect any reported mismatch.
Unknown permissions and ambiguous push destinations do not qualify for the admin path.

## Other pushes

Use the PR route of `git:commit` for scoped local changes. It validates the committed candidate and leaves the default branch unchanged.
The full maintenance gate below is for an explicitly requested repository-wide audit, not the ordinary delivery path.

```bash
node .vowen/scripts/pre-push-gate.mts
```

The gate prepares the workspace and runs required correctness and integrity
checks. Lint, formatting, and coverage run in separate quality workflows and do
not block a push.

Prepare (stops at first red):

1. `pnpm run update` - refresh tool/catalog pins (soak-held stay held)
2. `pnpm install` - reconcile the lockfile

Cheap verify (all run, failures accumulate):

3. `pnpm run check --all --release` - required vowen correctness, security,
   and release-integrity checks

Repair every required failure before re-running. Use `pnpm run preflight` for
local lint, formatting, type, and dispatch feedback. Coverage runs in its
scheduled/manual workflow ([`preflight-before-the-gate`](../../../../../../template/base/universal/docs/vowen/agents.md/preflight-before-the-gate.md)).

## Complete delivery

Report the confirmed remote SHA, PR URL when applicable, whether temporary
protections were restored, phase times, and any pending cleanup. Treat
protection restoration as part of delivery completion. If restoration fails or
is uncertain, prioritize recovery before another protected write or routine
follow-up; retain the recovery record until settings are restored and verified.
Add and run focused regression tests as a required background follow-up without another permission prompt. Verify the current pushed branch tip with `pnpm run ci:gates --remote`; Git provides the branch and SHA, and GitHub Actions provides the check result. A later push supersedes an earlier CI reminder; do not archive old SHAs. Repair failures through the scoped flow in [fix](../fix/SKILL.md). Continue independent delivery and release preparation while verification runs.

## Handoffs

Use [agent-ci](../agent-ci/SKILL.md) for local workflow reproduction.
Use [fix](../fix/SKILL.md) for registered repairs and exact-revision verification.
