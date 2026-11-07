# no-keel-fork-guard

PreToolUse Edit/Write hook that blocks edits to keel-canonical files inside downstream keel repos.

## What it enforces

The keel rule "Never fork keel-canonical files locally" (CLAUDE.md keel block, full reference at [`docs/vowen/agents.md/no-local-fork.md`](../../../../docs/vowen/agents.md/no-local-fork.md)).

Keel-canonical surfaces (anything tracked by `keel/scripts/repo/commit-cascade/manifest.mts`):

- `.config/vowen/oxlint-plugin/` - oxlint plugin index + rules
- `.git-hooks/` - commit-msg / pre-commit / pre-push entry shims + .mts helpers (git invokes the shims when `core.hooksPath` is set to this directory)
- `.claude/hooks/` - PreToolUse / PostToolUse hooks
- `.claude/skills/_shared/` - shared skill helpers
- `docs/vowen/agents.md/` - CLAUDE.md offshoot references

When Claude tries to Edit/Write a file under one of these prefixes in a keel member (any repo with `CLAUDE.md` carrying a `<keel-canonical>` block marker such as `<!-- <keel-canonical> -->`, except `keel/template/`), the hook exits 2 with a stderr message that:

1. States the rule.
2. Names the canonical file path inside `keel/template/...`.
3. Provides the exact `sync-scaffolding` command to cascade.
4. Documents the bypass phrase.

Edits inside `keel/template/` are ALLOWED - that IS the canonical home.

## Bypass

Reverting / overriding the block requires the user to type **`Allow keel-fork bypass`** verbatim in a recent user turn. The phrase is scoped to the current conversation; it does NOT carry across sessions. Per the broader bypass-phrase contract enforced by `no-revert-guard` and the keel CLAUDE.md "Hook bypasses" rule.

## Why a hook + a rule + a memory

- The CLAUDE.md keel block documents the policy (visible at every prompt).
- A user-memory entry keeps the assistant honest across sessions.
- This hook is the actual enforcement at edit time.

The hook catches the failure mode where Claude reaches for a "quick fix" in a downstream repo's canonical file (typically because the local copy has a known bug and the user is in a hurry to land something else). The block flips the workflow back to "fix-in-template, cascade out" where it belongs.

## Detection

For each Edit/Write/MultiEdit call:

1. Resolve `tool_input.file_path` to an absolute path.
2. Check if the path contains `/vowen/template/` - if yes, allow.
3. Walk up directories looking for a keel repo root: `package.json` AND `CLAUDE.md` carrying a `<keel-canonical>` block marker (`<!-- <keel-canonical> -->`).
4. If no keel repo root is found - the file is outside any keel repo - allow.
5. Compute the file path relative to the repo root.
6. **Keel-own-README exemption:** if the path is the root `README.md` AND the repo is the keel itself (identified by a `template/CLAUDE.md` marker via `isKeelRoot`), allow. The keel's root README is authored repo content (`# keel`, real badges), not a cascade copy of `template/README.md`. That template file is the `<REPO_NAME>` placeholder fresh repos adopt, a different file: the cascade synthesizes each downstream README from the placeholder and never overwrites the keel's own. A downstream repo has no `template/`, so its root README is already non-canonical and reaches this point allowed anyway.
7. **Keel-block exemption:** if the file carries `<keel-canonical>` block markers (`<!-- <keel-canonical> -->` … `<!-- </keel-canonical> -->`, on disk or in the incoming content), it's a hybrid whose content outside the markers is repo-owned, so allow. The sync's keel-block check re-validates the marked region at commit time.
8. If the relative path matches one of the canonical prefixes, check the bypass phrase.
9. No bypass → exit 2 with the explanation.

## Failing open

The hook fails open on its own bugs (exit 0 + stderr log) so a bad deploy can't brick the session. The CLAUDE.md rule + memory still document the policy as a backstop.

## Companion files

- `index.mts` - the hook itself.
- `test/index.test.mts` - node:test specs.
- `package.json` - workspace declaration so `taze` can see the hook's deps.
- `tsconfig.json` - keel-canonical TS config.

## Adding a new canonical surface

When a new directory becomes keel-canonical (cascades via sync-scaffolding):

1. Add it to `CANONICAL_PREFIXES` in `index.mts`.
2. Add it to the bullet list in this README.
3. Add it to the bullet list in `docs/vowen/agents.md/no-local-fork.md`.
4. Add the surface to the sync manifest.
