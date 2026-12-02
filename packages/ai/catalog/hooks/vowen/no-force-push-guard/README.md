# no-force-push-guard

PreToolUse(Bash) hook that blocks a `git push` carrying any force flag unless the user has authorized it with the canonical phrase `Allow force-push bypass` (or a legacy alias) in a recent user turn.

A force push to a branch with an open PR is allowed without a bypass phrase. The guard resolves the checkout from the command and the tool payload's working directory before confirming the PR, so isolated PR worktrees use the same path.

A pinned-lease push can pass without GitHub access when it updates the current tracked feature branch from the tool's working directory. The guard requires matching upstream, lease SHA, remote-tracking ref, known remote default, and one fetch/push URL. This check does not establish PR status or branch ownership.

## What it blocks

| Pattern                                        | Bypass phrase                             |
| ---------------------------------------------- | ----------------------------------------- |
| `git push --force` / `-f`                      | blocked; use a pinned lease               |
| `git push --force-with-lease[=<branch>:<sha>]` | `Allow force <branch> bypass`             |
| Protected branch lease push to `<branch>`      | `Allow force <branch> bypass`             |
| `git push --force-if-includes`                 | blocked unless paired with a pinned lease |

Force pushes must use `--force-with-lease` with an explicit expected ref and object ID. Use one branch-scoped phrase, such as `Allow force main bypass`. That single phrase authorizes the force push across repositories and satisfies both the force-push and protected-branch guards. Bare `--force` is not an allowed form.

Two legacy aliases for the general force-push phrase are still accepted so existing docs/habits keep working:

- `Allow force-with-lease bypass`
- `Allow force-push-hard bypass`

## The vowen default

For a missing lease, the block message points to the pinned-lease form:

```sh
git fetch origin
git push --force-with-lease=<branch>:<expected-sha> origin <branch>
```

The block message also gives the exact branch-scoped authorization phrase. Keep it short enough to act on at a glance.

## Inline sentinel: `SQUASH_HISTORY=1`

The `squashing-history` skill force-pushes the collapsed default branch as an intrinsic part of the squash - the tree is byte-verified identical to a backup branch first. A command prefixed with `SQUASH_HISTORY=1` is checked against `_shared/squash-sentinel.mts`'s hardened shape (exactly one un-chained `git push --force`/`--force-with-lease`/`-f` to a bare remote plus at most one plain branch ref, no refspec, `--mirror`, `--all`, `--delete`, or `--no-verify`) and, when it matches, passes without the typed phrase. Any deviation falls back to needing the phrase.

## How the bypass works

Same transcript scan every vowen guard uses (`_shared/transcript.mts`): the hook reads the conversation transcript and searches recent user-turn text for one of the accepted phrases. The match is case-insensitive; hyphens/spaces/dashes fold together, but every word must appear in order. A phrase from a previous session does not carry over.

## Why split out of no-revert-guard

One surface per concern. `no-revert-guard` now only blocks destructive git (checkout/restore/reset/stash/clean/rm) and the vowen-convention hook bypasses (`--no-verify`, `--no-gpg-sign`, asset-download, stash, bash-write). Force-push detection and the canonical-lease teaching is its own concern with its own phrase.

## Universal, not vowen-only

Clobbering remote work is hazardous in any repo. Unlike the vowen-convention checks that stand down outside a vowen member (`isVowenTarget`), this guard fires everywhere.

## Failing open

Fails open on its own bugs (exit 0 + stderr log): the same trade-off every vowen guard makes. A buggy hook silently allowing the destructive push beats one that crashes and hangs the session.

## Companion files

- `index.mts` - the hook itself
- `package.json` - declares the hook as a workspace package
- `tsconfig.json` - vowen-canonical TS config for hooks

## Test

```sh
pnpm test test/repo/unit/hooks/no-force-push-guard.test.mts
```
