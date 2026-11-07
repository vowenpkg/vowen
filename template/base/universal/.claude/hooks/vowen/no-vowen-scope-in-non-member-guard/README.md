# no-keel-scope-in-non-member-guard

**Type:** PreToolUse hook (GUARD - blocks). Global: it fires in any cwd.

## What it does

Blocks `git commit` when the subject carries the conventional scope
`keel` - `chore(keel): …`, `fix(keel)!: …` - and the target repo's
origin remote is NOT in the keel roster. The incident this codifies:
a keel sweep treated a non-member clone under ~/projects as keel
surface and landed a keel-convention commit there. A keel-scoped
subject asserts "this is keel work", so a non-member origin means
the tooling is aimed at the wrong repo - the commit-message shape is
the clean, deterministic signal (the commit-message-format-guard
precedent).

Scoped, not absolute: only the exact scope `keel` fires; any other
scope, an unscoped subject, or a non-conventional subject is out of
scope. Fails OPEN when the origin remote is unresolvable - an
unclassifiable repo must not block unrelated commits.

Detection model mirrors no-non-keel-push-guard: resolve the TARGET
directory (`git -C <dir>`, a leading `cd <dir> && …`, else the hook's
cwd), read its origin remote, and block when the slug is outside the
roster (.claude/skills/vowen/cascading-commits/lib/vowen-repos.json).

Bypass: `Allow keel-scope-commit bypass` - the scoped form
`Allow keel-scope-commit bypass: <repo>` is preferred; it authorizes
exactly one repo.

## Bypass

Bypass slug: `keel-scope-commit`. The grant phrase is typed by the operator; an agent relaying it never counts as a grant.
