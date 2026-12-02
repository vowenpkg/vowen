# squash-freeze-boundary-guard

**Type:** PreToolUse hook (GUARD - blocks).

## What it does

Blocks a MANUAL full-root history flatten in a repo that has a frozen
release boundary - the same hazard `squashing-history`'s runtime
freeze-boundary resolution (`resolveFreezeBoundaryForRepo`) exists to
prevent, caught here BEFORE a hand-rolled command ever reaches git. Three
shapes, all of them mint (or land on) a NEW root with no ancestor:

1. `git reset --soft <ref>` where `<ref>` resolves to the repo's ROOT
   commit - the first half of a hand-rolled full-root squash.
2. `git rebase --root` (any form) - rebases the whole branch onto a new
   root, discarding every parent link below it.
3. `git commit-tree <tree>` with NO `-p <parent>` - mints a PARENTLESS
   commit, the exact shape `mintSquashRoot()` uses, run by hand instead
   of through the runner.

Gated on a CHEAP, LOCAL, no-network signal: the repo opts into
`squash-history`, its roster declares npm or Cargo publishing, and the
matching root manifest reports a REAL (non-`0.0.0`) version. Private npm
packages and non-registry release channels do not freeze source history.
This is a best-effort heuristic, not the authoritative check.
`resolveFreezeBoundaryForRepo` reads the registries and verifies commit
ancestry. The sanctioned runner uses that result as the safety check.

Fails open on parse / payload errors, outside a vowen repo, on a repo
still at the placeholder version, and on a repo not opted into
`squash-history` at all - this guard's whole job is the frozen-zone case.

## Bypass

Bypass slug: `squash-freeze-boundary`. The grant phrase is typed by the operator; an agent relaying it never counts as a grant.
