# no-vowen-fork-guard

PreToolUse Edit/Write hook that blocks edits to vowen-canonical files inside downstream vowen repos.

## What it enforces

The vowen rule "Never fork vowen-canonical files locally" (CLAUDE.md vowen block, full reference at [`docs/vowen/agents.md/no-local-fork.md`](../../../../../template/base/universal/docs/vowen/agents.md/no-local-fork.md)).

Vowen-canonical surfaces (anything tracked by `vowen/scripts/repo/commit-sync/manifest.mts`):

- `.config/oxlint-plugin/` - oxlint plugin index + rules
- `.git-hooks/` - commit-msg / pre-commit / pre-push entry shims + .mts helpers (git invokes the shims when `core.hooksPath` is set to this directory)
- `.claude/hooks/` - PreToolUse / PostToolUse hooks
- `.claude/skills/_shared/` - shared skill helpers
- `docs/vowen/agents.md/` - CLAUDE.md offshoot references

When Claude tries to Edit/Write a file under one of these prefixes in a vowen member (any repo with `CLAUDE.md` carrying a `<vowen-canonical>` block marker such as `<!-- <vowen-canonical> -->`, except `vowen/template/`), the hook exits 2 with a stderr message that:

1. States the rule.
2. Names the canonical file path inside `vowen/template/...`.
3. Provides the exact `sync-scaffolding` command to sync.
4. Documents the bypass phrase.

Edits inside `vowen/template/` are ALLOWED - that IS the canonical home.

## Bypass

Reverting / overriding the block requires the user to type **`Allow vowen-fork bypass`** verbatim in a recent user turn. The phrase is scoped to the current conversation; it does NOT carry across sessions. Per the broader bypass-phrase contract enforced by `no-revert-guard` and the vowen CLAUDE.md "Hook bypasses" rule.

## Why a hook + a rule + a memory

- The CLAUDE.md vowen block documents the policy (visible at every prompt).
- A user-memory entry keeps the assistant honest across sessions.
- This hook is the actual enforcement at edit time.

The hook catches the failure mode where Claude reaches for a "quick fix" in a downstream repo's canonical file (typically because the local copy has a known bug and the user is in a hurry to land something else). The block flips the workflow back to "fix-in-template, sync out" where it belongs.

## Detection

For each Edit/Write/MultiEdit call:

1. Resolve `tool_input.file_path` to an absolute path.
2. Check if the path contains `/vowen/template/` - if yes, allow.
3. Walk up directories looking for a vowen repo root: `package.json` AND `CLAUDE.md` carrying a `<vowen-canonical>` block marker (`<!-- <vowen-canonical> -->`).
4. If no vowen repo root is found - the file is outside any vowen repo - allow.
5. Compute the file path relative to the repo root.
6. **Vowen-own-README exemption:** if the path is the root `README.md` AND the repo is the vowen itself (identified by a `template/CLAUDE.md` marker via `isVowenRoot`), allow. The vowen's root README is authored repo content (`# vowen`, real badges), not a sync copy of `template/README.md`. That template file is the `<REPO_NAME>` placeholder fresh repos adopt, a different file: the sync synthesizes each downstream README from the placeholder and never overwrites the vowen's own. A downstream repo has no `template/`, so its root README is already non-canonical and reaches this point allowed anyway.
7. **Vowen-block exemption:** if the file carries `<vowen-canonical>` block markers (`<!-- <vowen-canonical> -->` … `<!-- </vowen-canonical> -->`, on disk or in the incoming content), it's a hybrid whose content outside the markers is repo-owned, so allow. The sync's vowen-block check re-validates the marked region at commit time.
8. If the relative path matches one of the canonical prefixes, check the bypass phrase.
9. No bypass → exit 2 with the explanation.

## Failing open

The hook fails open on its own bugs (exit 0 + stderr log) so a bad deploy can't brick the session. The CLAUDE.md rule + memory still document the policy as a backstop.

## Companion files

- `index.mts` - the hook itself.
- `test/index.test.mts` - node:test specs.
- `package.json` - workspace declaration so `taze` can see the hook's deps.
- `tsconfig.json` - vowen-canonical TS config.

## Adding a new canonical surface

When a new directory becomes vowen-canonical (syncs via sync-scaffolding):

1. Add it to `CANONICAL_PREFIXES` in `index.mts`.
2. Add it to the bullet list in this README.
3. Add it to the bullet list in `docs/vowen/agents.md/no-local-fork.md`.
4. Add the surface to the sync manifest.
