# Worktree hygiene

Finish a code change → **commit it**. Don't end a turn with uncommitted edits, untracked files, or staged-but-uncommitted hunks. A dirty worktree is a half-finished job. The next session, the next agent, or your own future `git checkout` trips over it, and the user cleans up after you.

## Rules

- **Create agent worktrees through `pnpm run worktree:create <feature> --agent <alias> --scope <repo-path>`.** Declared paths describe the task. The creator records the session owner outside the tracked tree and allocates a private directory under `os.tmpdir()`. Edit inside your owned worktree. Never enter another session's topic worktree or create worktrees beside the repository or under `.claude/worktrees/`.
  - When the primary checkout and `os.tmpdir()` share a Copy-on-Write filesystem (APFS `clonefile` or Linux Btrfs/XFS reflink), `worktree:create` automatically clones clean tracked files with zero-copy extents without leaking dirty edits or untracked files, and CoW-hydrates gitignored reproducible build outputs (`target/`, `dist/`, `build/`, `out/`, and relative-linked `node_modules/` when lockfiles match) so parallel worktrees start warm at near-zero extra disk space and remain removable by `worktree-sweep`. On unsupported filesystems or cross-volume temp dirs, it falls back transparently to standard `git worktree add`.
- **One task, one worktree.** Commit the task's coherent changes, land those commits on the selected local target through the shared engine, then remove the clean source worktree. Git commits and worktree state carry the work; do not create a parallel task receipt or process ledger.

- **After finishing a logical unit of work, commit it.** Use a Conventional Commits message per the _Commits & PRs_ rule. Never leave the working tree dirty between turns.
- **Assume every dirty path in your task worktree or on the default branch is intended to land.** Inspect each path, fix it forward, and land it. Per-file transcript history does not establish a competing owner.
- **Commit all dirty and staged files before a squash.** Include non-ignored untracked files. Do not stash them or use a clean checkout to omit them. History-refresh scripts create a signed checkpoint before selecting the source tree; if files change during that checkpoint, stop before rewriting history.
- **Review the complete staged diff.** Explicit paths, broad adds, and whole-index commits are allowed in an owned worktree and on the default branch. `git add -f` remains forbidden for paths containing `/node_modules/` or `package-lock.json` under `.claude/hooks/*/` or `.claude/skills/*/` (`node-modules-staging-guard`).
- **Rename with `mv`, not `git mv`.** A plain move keeps staging at commit time. Include both paths in the reviewed commit (`overeager-staging-guard`).
- **Stage only when you're about to commit.** Put `git add` and `git commit` on the same line (chained with `&&`) or in the same Bash call. Don't stage as a side-effect of "preparing". Staging belongs at commit time. A turn that ends with staged-but-uncommitted hunks is the failure mode the previous bullet warns against (enforced by `.claude/hooks/vowen/no-orphaned-staging/`).
- **If you can't commit yet** (mid-refactor, tests failing, waiting on the user), say so in the turn summary. The user needs to know the dirty state is intentional. Silent dirty worktrees are the failure mode.
- **`git worktree add` worktrees.** Same rule, sharper. Leave the task-worktree clean (committed + pushed) before `git worktree remove`. Otherwise the removal refuses and the work strands.

## Branch discipline (and the checkout trap)

"Smallest chunks" governs the _commit_, not the _branch_. A fresh branch holds a whole queue of related commits: **one logical change does not mean one commit, and one branch is not one commit.** The `no-branch-reuse-nudge` enforces this: it fires only when you commit onto a branch that already has a **remote upstream**, a shared branch others may have pushed to. It stays silent on the default branch and on a fresh local branch with no upstream. So:

- **Stack related commits on one fresh local branch.** Building a multi-fix queue? Commit each fix onto the same branch, in order. That is correct and expected, not "branch reuse."
- **"Shared" = has a remote upstream.** Only then cut a new branch. A local-only branch is yours to keep committing to.
- **Never `git checkout` / `git switch` to another branch to "start the next chunk."** Switching branches:
  - discards uncommitted working-tree edits (they don't follow you if they conflict), and
  - **reverts commits that live only on the branch you left**: the new branch doesn't have them, so your files snap back to that branch's state.
- **To move a commit between branches, `git cherry-pick` it.** Never switch away from work in progress and hope it follows.

Example: mid-queue on a multi-fix branch, `git checkout <default>` to "branch the next fix off the default" reverts the first fix's already-committed source changes, that fix lives only on the abandoned branch, and leaves the working tree on a branch missing it. To move a commit, `cherry-pick` it onto the target. Never leave the branch holding the queue.

## The principle

The working tree at end-of-turn should match where the user thinks the work is. "Done" means committed. Anything else is paused, and you announce pauses.

## Parallel sessions amplify the cost

Feature sessions use separate owned worktrees and separate indexes. The default branch is the shared landing destination. Serialize its updates through the canonical landing engine, preserve all intended changes, and do not race an active Git operation.

## Worktree removal can dangle the main checkout's pnpm links

Creating a `git worktree` can make pnpm relink the **shared store** into that
worktree's path. When the worktree is later removed or pruned, the **main**
checkout's `node_modules` symlinks (for example
`node_modules/<package>`) are left pointing at the deleted
directory:

<details>
<summary><b>Detail</b>: the worked steps (3 snippets)</summary>

```text
node_modules/<package> -> ../../../<removed-worktree>/node_modules/.pnpm/...
```

Every vowen hook that imports a lib subpath then dies at module resolution:

```text
Error [ERR_MODULE_NOT_FOUND]: Cannot find package '<package>'
```

The fix is `pnpm install` in the **main** checkout: it rebuilds the links from
the lockfile, restoring the symlink to the local store (`../.pnpm/...`). Run it
under the pinned Node (see the Node-version rule).

If pnpm must replace `node_modules` without a TTY, use the explicit install repair:

```sh
pnpm install --force
```

The `worktree-remove-relink-nudge` PostToolUse hook nudges this step after a
`git worktree remove` / `git worktree prune`. It's a reminder, never a blocker.

</details>

### Throwaway cherry-pick worktrees

A common safe pattern is a throwaway worktree off `origin/<default>` to
cherry-pick + push a single commit (when local `main` has diverged). After
`git worktree remove`-ing it, run `pnpm i` in the main checkout to relink. The
cherry-pick worktree's pnpm install is what stole the link.

### Cleanup after landing and during visits

After merging worktree changes into a local branch, run the shared worktree sweep against that retained branch.
The target can be the default branch or a branch prepared for a pull request.
The landing engine does this after a successful local update.
The worktree sweep hook also runs after Git merge and cherry-pick commands.

Session start and session stop provide a recurring cleanup check.
Visits share a six-hour stamp in the common Git directory, across all worktrees.
A repository lock prevents concurrent sweeps. Failed or incomplete sweeps do not advance the stamp.
Active or recently edited sources receive another check on the first visit after five minutes.
Landing records its retained branch for later visits, including branches prepared for pull requests.
Landing bypasses the visit interval. Hooks and successful landings queue a detached maintenance worker.
The worker exits within sixty seconds and stops its child processes when it exits.
It reserves fifty seconds for removal checks and uses bounded discovery calls.
A saved cursor advances after each candidate, so slow candidates cannot prevent later candidates from receiving a check.

`.vowen/scripts/worktree-sweep.mts` owns the removal checks for every caller.
Automatic sweeps preserve the primary checkout, active processes, locked worktrees, dirty worktrees, and content without verified containment. They use Git status and open-process checks for current activity; a recent commit timestamp alone does not delay safe cleanup.
It never deletes branches. Missing remote branches and old commits do not prove that a worktree is safe to remove.
For declared upstream checkouts, removal also verifies pinned revisions, contained Git metadata, clean files, and retained local history.
Git can require one `--force` for a worktree with private submodule metadata.
The sweeper permits it only after those checks pass and the worktree snapshot remains unchanged.
Tracked gitlinks and unknown metadata block removal. Ignored local files and unmerged commits also block ordinary cleanup.
Review the exact candidate's changed files and unmerged commits, land useful work, then run `pnpm run worktree:discard-reviewed <path>` to preview discarding the remaining unwanted work. Add `--fix` to remove only that candidate, including dirty or ignored local contents; its branch ref remains.
Reviewed discard bypasses ordinary dirty and unmerged retention. It still preserves active, locked, primary, target, dependency-linked, and unsafe-submodule worktrees. Failed or incomplete safety probes keep the candidate.
Locked worktrees remain protected.
A source worktree still in use remains until a later visit can remove it safely.
Successful cleanup stays silent. Cleanup failures do not change the result of a successful merge.
The Git directory stores a bounded receipt at `vowen/worktree-sweep/receipt.json`.
The receipt records the worker PID, completion status, removal count, and up to twenty errors.

Use `pnpm run sweep:worktrees --fix` for an explicit sweep.
For a pull request branch, add `--target <local-branch>`.
All harnesses use the same script and safety checks.

### Land a worktree queue

Use `pnpm run worktree:land` to preview pending work against the local default branch.
Add `--target <local-branch>` to select another destination and `--fix` to apply the queue.
The command checks for Git operations, unsafe submodules, and open processes before it checkpoints dirty source files. It does not use unrelated claim or dependency-tree scans to block local commit retention. It recognizes a rename already present on the target and keeps the target's newer file and lockfile state. It prepares a signed landing and verifies the target SHA and tree. The full cleanup safety checks still apply before worktree removal.
Local landing uses the deferred quality policy; integrity verification does not replace lint, type checks, or tests.
Source conflicts stay in the report while independent entries continue.
Active work, unique dirty files, and unverified content remain in their worktrees.
Clean backups and changes landed under different SHAs require verified containment before removal.
Passive cleanup never starts a landing queue.

## Land fast: smallest chunks, push, never hand-dance a divergence

"Smallest chunks, land ASAP" governs the whole loop, from the commit through the push:

- **Never `git checkout` / `git switch` mid-queue.** Covered above under
  branch discipline; repeated here because it is the top cause of a lost
  in-flight commit.
- **Local landing and pushing are separate.** A verified local landing puts the work on the selected local branch. Report its SHA. Push only when the delivery request includes remote publication.
- **A diverged `main` gets `managing-worktrees land`, not a hand-rolled
  cherry-pick.** When local and origin `main` have both moved, resolve it
  through the `managing-worktrees` engine (see
  [parallel-claude-sessions](parallel-claude-sessions.md#origin-main-is-never-authoritative-over-local-main)),
  not by picking commits across branches by hand.

## Enforcement

- `.claude/hooks/vowen/commit-cadence-nudge/` - reminds to commit each logical step inside a worktree and pass the pre-merge gate before landing.
- `.claude/hooks/vowen/dirty-worktree-stop-guard/` - blocks ending a turn with eligible uncommitted changes in the current checkout, including linked worktrees.
- `.claude/hooks/vowen/land-fast-nudge/` - fires when the default branch has diverged from origin and points at the `managing-worktrees land` engine.
- `.claude/hooks/vowen/no-branch-reuse-nudge/` - reminds against committing onto a non-default branch that already has a remote upstream.
- `.claude/hooks/vowen/no-orphaned-staging/` - blocks ending a turn with staged-but-uncommitted hunks.
- `.claude/hooks/vowen/node-modules-staging-guard/` - blocks `git add -f` on `node_modules` / `package-lock.json` paths under `.claude/hooks/*/` or `.claude/skills/*/`.
- `.claude/hooks/vowen/stale-node-modules-nudge/` - nudges a headless-safe `pnpm install` when `node_modules` looks stale after a worktree operation.
- `.claude/hooks/vowen/unpushed-main-nudge/` - nags to push when local `main` is ahead of origin.
- `.claude/hooks/vowen/worktree-remove-relink-nudge/` - nudges `pnpm i` after `git worktree remove` / `git worktree prune` to fix dangled `node_modules` links.
