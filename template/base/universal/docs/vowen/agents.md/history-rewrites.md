# Vowen default-branch history policy

Admin status is advisory during a history preview. The preview warns when it
cannot confirm admin access. A preview does not authorize a rewrite or push.

History refreshes use an ordinary lease-pinned Git push for Vowen and
member repositories. The target repository's current settings decide whether
the push is allowed. A rejected push does not change settings. The separate
`github:admin:push` operation is for explicitly authorized temporary settings
changes.

Run the current entry point to inspect a plan:

```bash
pnpm run git:history --dry-run
```

`git:history` checks vowen membership, visibility, full history, and verified
release tags. It reports unconfirmed admin access as a warning. It only previews
and has no apply mode. The squash runner uses an ordinary lease-pinned Git push.

Vowen keeps a single root commit. The `squash-history` opt-in permits a
private member to use full squash before a package release records a source
SHA. Once npm or crates.io records a released source SHA, both private and
public members use logical consolidation above that boundary. A Homebrew
release creates the same boundary only when its published artifact records a
source SHA. GHCR and Homebrew artifacts without a source SHA do not create a
package-release boundary. Preserve every verified release tag and every
registry-recorded source commit in the branch ancestry. If a registry release
exists but its source SHA cannot be verified, do not propose a rewrite.
The npm probe reads the released version's `gitHead` or matching SLSA source
attestation. The crates.io probe reads that exact version's
`.cargo_vcs_info.json` commit.

Keep commit messages and trees correct. A squash preserves the selected tree,
and a public consolidation preserves release commit identities. Attribution,
secrets, and private names must never enter a commit or public surface.

## The server-side ref-protection block, and its temporary exemption

Clearing the local guards leaves a second wall. Every vowen repo carries two
repo-level protection rulesets, each created and converged by the one check
script that owns its shape:

<details>
<summary><b>Detail</b>: the full list (8 entries)</summary>

- `vowen-main-protection`, from
  `.vowen/scripts/check/main-branch-rules-are-enforced.mts`: target `branch`,
  `~DEFAULT_BRANCH`, rules `deletion` + `non_fast_forward`.
- `vowen-tag-protection`, from
  `.vowen/scripts/check/release-tags-are-immutable.mts`: target `tag`,
  `refs/tags/v*`, rules `deletion` + `non_fast_forward`.

Both carry **zero bypass actors**, so GitHub rejects a force-push to the default
branch and a delete of any `v*` tag even after `no-force-push-guard` has stood
aside. `current_user_can_bypass` reads `never` for a repo admin too. A
squash-history flatten, a lease-force reconcile, and an amend-and-push hit the
branch ruleset; deleting a loose alias tag such as `v1` hits the tag ruleset.
Deleting that alias is the sanctioned remedy for a floating tag, because a
mutable `v*` ref lets the bytes behind a consumer's pin change underneath them.

The exemption is a temporary self-grant, and it runs through one script:

```bash
# Who can bypass the branch ruleset right now? (read-only, the default)
node .vowen/scripts/grant-ruleset-bypass.mts <repo>

# Exempt yourself, push, then hand the exemption back.
node .vowen/scripts/grant-ruleset-bypass.mts <repo> --grant --yes
node .vowen/scripts/grant-ruleset-bypass.mts <repo> --revoke

# The same three moves against the tag ruleset, to delete a v1 alias tag.
node .vowen/scripts/grant-ruleset-bypass.mts <repo> --tags
node .vowen/scripts/grant-ruleset-bypass.mts <repo> --grant --yes --tags
node .vowen/scripts/grant-ruleset-bypass.mts <repo> --revoke --tags
```

- **The ruleset is a flag, and the default never moved.** No flag, or the
  explicit `--branch`, selects `vowen-main-protection`; `--tags` selects
  `vowen-tag-protection`. Both identities come from
  `.vowen/scripts/github/managed-ruleset-identity.mts`, which reads each
  ruleset's name, target, ref includes, and owning `--fix` command off the check
  script that owns it. A third managed ruleset is one more table entry.
- **Never hand-run `gh api` against a ruleset.** A hand-written full body
  silently rewrites whatever it omits: that is how a PUT meant to add one
  bypass actor drops `non_fast_forward` for everyone. The script reads the
  ruleset, replaces only `bypass_actors`, writes it back, then re-reads and
  fails loud if any rule type disappeared.
- **The grant expires on the next `--fix` run.** The canonical body each check
  writes has no `bypass_actors` field at all, so the owning check's next `--fix`
  wipes every grant on its ruleset. GitHub also logs a
  `Bypassed rule violations` entry on each use. Nothing here is durable, and
  the script prints both facts on every grant.
- **It is reflexive only.** There is no `--user` flag: the actor is always the
  authenticated `gh` account, so the tool can exempt the person running it and
  nobody else. `--grant` additionally requires `--yes`.
- **It never creates a ruleset, and never writes the wrong one.** An absent
  managed ruleset is a hard stop pointing at the owning `--fix` command. A
  ruleset whose live target disagrees with the selected identity is refused
  before any write, so a `--tags` run cannot land on a branch ruleset.
- **Revoke when done.** Waiting for the next `--fix` run works, but leaves a
  live exemption sitting on the repo until then.

</details>

## Strip attribution with the script, never a rebase dance

When the pre-push gate reports "AI attribution found in commit messages", the
owner is:

```bash
node .vowen/scripts/strip-ai-tags.mts --base <ref> [--dry-run]
```

It walks `base..HEAD` with plumbing, rewords ONLY flagged messages (shared
detector: `.claude/hooks/vowen/_shared/ai-attribution.mts`), preserves trees, author
identity, and author dates, re-signs through the normal signing config,
verifies the final tree byte-identical, and re-scans the result. A
hand-scripted `git rebase -i` with `GIT_SEQUENCE_EDITOR`/`GIT_EDITOR` editors
is banned by `attribution-rewrite-nudge`: it is quoting-fragile, silently
no-ops when the todo regex misses, and verifies nothing. All three failure
modes happened live (vowen-mcp, 2026-07-10) before the script existed.

## Never `filter-branch`: it drops signatures and keeps the committer

`history-rewrite-guard` BLOCKS `git filter-branch`, `git filter-repo` (both the
subcommand and the standalone `git-filter-repo` binary), and a `git commit-tree`
with no `-S`/`--gpg-sign`. Bypass slug: `history-rewrite`.

Two defects, both silent, both fatal on a branch whose ruleset requires verified
signatures:

<details>
<summary><b>The two defects in full</b>: signatures dropped on every re-created commit, and the original GIT_COMMITTER_* restored so even a re-signed rewrite fails verification</summary>

- **Signatures are dropped.** `filter-branch` re-creates every commit, and a
  re-created commit is unsigned unless you ask for a signature. Nothing warns
  you; the next `commits-are-signed` check or the push itself is the first
  signal.
- **The committer is restored.** `filter-branch` puts the ORIGINAL
  `GIT_COMMITTER_NAME` / `GIT_COMMITTER_EMAIL` / `GIT_COMMITTER_DATE` back on
  each rewritten commit. So even re-signing with
  `--commit-filter 'git commit-tree -S "$@"'` fails GitHub verification: your
  signature disagrees with the restored committer field.

</details>

Two invariants hold for any rewrite:

1. **Sign every re-minted commit** - pass `-S`.
2. **Let the committer default** to whoever runs the rewrite. Set only
   `GIT_AUTHOR_NAME` / `GIT_AUTHOR_EMAIL` / `GIT_AUTHOR_DATE`; never restore
   `GIT_COMMITTER_*`.

`git rebase` holds both naturally, and `.vowen/scripts/strip-ai-tags.mts`
holds both explicitly (`commit-tree … -S`, author env only). BFG Repo-Cleaner
has the same re-mint problem and is not a sanctioned path either.

Both defects have landed for real: a hand-rolled `filter-branch --msg-filter`,
reached for to strip one trailer instead of the script that already owned the
operation, left a branch-worth of unsigned commits that only `commits-are-signed`
caught, and the re-signed retry was still rejected: "Commits must have verified
signatures."

## Keep release commits on the target lineage

Public history plans preserve every verified release-tag commit already
reachable from the default-branch tip. The selected first-parent boundary must
contain all these commits in its ancestry, including releases from merged
side branches. A tag that points to an unreachable commit does not block the
plan. Its ref stays unchanged.

The current `git:history` command only previews a plan. It does not create a
backup, change refs, or push commits. A public default-branch rewrite requires
an apply command that enforces this plan.

## What a public consolidation preserves

The plan uses the branch tip as the content source. It groups eligible
unreleased commits after the first-parent boundary that contains all verified,
reachable release-tag commits. These release commits and tag SHAs stay
unchanged. The preview does not create commits or backups. No apply mode is
available.

## Subagents: a worktree is not durable storage

`tidying-worktrees` and `managing-worktrees` prune worktrees automatically
(`git worktree prune` plus a `--force` removal of anything the removability
predicate calls spent). A subagent that treats its worktree as the durable
copy of its own work, or a commit SHA as a stable handle, can lose both.

- **Land to your own branch continuously.** Never let work live only in the
  worktree. Commit and push (or land to local main) as you go: a worktree
  that gets swept mid-task takes any unlanded commit with it.
- **Identify your work by subject, not SHA.** A squash or a lease-force
  reconcile mints new commit objects for the same tree; the SHA you saw
  earlier will not resolve. Match on the commit subject / your own diff
  instead of pinning to a specific hash.
- **A live rewrite in progress is a pause signal.** If a squash or history
  rewrite is running, or `main`'s history changes under you mid-task, stop
  mutating git state, report what you saw, and wait. Don't try to reconcile
  a moving target yourself.
- **Never reset or rewind local main to origin.** Origin moving ahead by a
  squash/rewrite is not newer truth. Reconcile forward and preserve local work.

A hook that watched for an in-progress rewrite (a lockfile, a running
`squashing-history` process, a `SQUASH_HISTORY` env sentinel) and warned a
subagent before it mutated git state would catch this earlier than a lost-work
postmortem; nothing currently does.

## Incident this codifies

vowen-mcp, 2026-07-10: a morning sweep consolidation force-pushed rewritten
history; the evening "consolidate since the last npm release" resolved the
`v0.0.20` tag to the replaced lineage, resurrected an AI-attributed commit
the rewrite had removed, and the pre-push gate rejected the push. Three
rebase-reword hand-attempts then failed silently (quoting, todo-regex miss,
no verification) before the branch was re-anchored onto origin's lineage.
