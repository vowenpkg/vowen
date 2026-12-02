---
name: managing-pnpm-workspaces
description: Maintain pnpm catalogs, pins, and lockfiles through vowen scripts.
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# Managing pnpm workspaces

Use this skill for workspace edits and package-manager upgrades.

1. Read [catalog-policy.md](references/catalog-policy.md).
2. Identify canonical ownership. Edit shared versions in the vowen catalog and
   declare actual consumers as `catalog:`. Preserve unrelated changes.
3. For a manager upgrade, update the exact tool pin and verify every supported
   asset's integrity. Run `pnpm run update:pnpm` to synchronize compatibility
   fields and the lockfile's selected manager through the verified binary.
   Use `--offline` when the required artifacts are already cached.
   Verify the managed `pnpm --version` result, not only the downloaded binary.
   For npm installation, follow the [tool procedure](../updating/reference.md#tool-pins-and-installed-tools).
4. Reconcile the install, then verify `pnpm install --frozen-lockfile`. When
   offline behavior is required, verify a frozen offline install after populating
   the store. Run the repository's prepare/setup entry too; a cached install can
   skip lifecycle work. Run focused tests and relevant vowen checks.
5. Dogfood canonical edits and distribute through the normal vowen pack and
   sync flow. Commit only reviewed, owned paths.

Use existing MCP ownership and verification tools documented in
[updating](../updating/reference.md#vowen-mcp). Package scripts remain the
maintenance entry points. Use
[deduping-dependencies](../deduping-dependencies/SKILL.md) for duplicate trees.
