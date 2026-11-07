---
name: updating
description: Update dependencies, pnpm, npm, and security tools with verified pins and lockfiles.
user-invocable: true
allowed-tools: Read, Edit, Grep, Glob, Bash(pnpm:*), Bash(git:*), Bash(node:*)
model: claude-haiku-4-5
context: fork
metadata:
  internal: true
---

# Updating

Use this skill for dependency, pnpm, npm, or security-tool updates.
Use existing maintenance scripts for the requested scope. A single tool bump
does not require a full dependency update. For dependency vulnerability findings,
use [updating-security](../updating-security/SKILL.md).

## Procedure

1. Inspect the working tree and identify canonical files. Preserve unrelated
   edits. Use keel MCP ownership tools when available.
2. Read the selected script's `--describe` and `--help`. For a full maintenance
   wave, run `pnpm run update`. It updates dependency ecosystems, tool pins,
   pricing, and keel scaffolding. For a narrower request, select the existing
   runner from [the reference](reference.md).
3. Inspect the result and changed files. Some ecosystem failures are nonfatal.
   Resolve failures in the requested scope; exit zero alone does not prove
   that every ecosystem updated.
4. Verify consistency with `pnpm install --frozen-lockfile`. Run relevant checks
   and tests. Use the MCP verification tools in [the reference](reference.md)
   when available.
5. Dogfood canonical keel changes, then follow
   [cascading-commits](../cascading-commits/SKILL.md) for distribution.
6. Commit only reviewed paths under the repository's signing and push policy.
   Report selected versions, verification results, and unresolved failures.

## Package-manager updates

Use [managing-pnpm-workspaces](../managing-pnpm-workspaces/SKILL.md) for pnpm
or npm changes. Keep the exact tool version and platform integrity values
together. `devEngines.packageManager` and `engines` express compatibility ranges;
they are not the binary pin. Run `pnpm run update:pnpm` to synchronize those
fields and repair the pnpm lockfile selection. This command does not install npm.
Verify the managed launcher resolves the selected version after installation.
Do not add a Corepack `packageManager`
field or temporarily replace a compatibility range with an exact version.

## Security-tool updates

Use [the tool procedure](reference.md#tool-pins-and-installed-tools) for sfw,
zizmor, and other scanners. Dependency alert remediation uses
[updating-security](../updating-security/SKILL.md).

Read [the reference](reference.md) for targeted maintenance and completion
checks. The scheduled workflow uses `scripts/vowen/weekly-update.mts`; this skill
does not replace that runner.
