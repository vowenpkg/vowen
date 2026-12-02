---
name: refreshing-history
description: Squash eligible unreleased history into a signed commit while preserving published source commits.
user-invocable: true
allowed-tools: AskUserQuestion, Bash(git:*), Bash(pnpm:*), Bash(diff:*), Bash(ls:*)
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# Squash history

Squash eligible local default-branch history without changing its tree. Without
a published-source boundary, the runner creates one signed root commit. With a
boundary, it preserves published commits and squashes only the unreleased tail.

## When to use

- Start a clean baseline after the team approves a history rewrite.
- Refresh several vowen repositories with one reviewed operation per repository.
- Replace unreleased history that contains temporary development commits.

Before rewriting, run `pnpm run git:history --dry-run`. Squash only when no
published source boundary exists; otherwise use smart consolidation to retain
published SHAs. History rewrites are separate, deliberate operations. They do
not change repository settings or use the settings-exemption push.

Do not use this skill to remove selected commits. Use an interactive rebase for that task.

## Run

```bash
pnpm run git:history:squash <repo-path>
```

The runner resolves the default branch and requires that branch to be checked out.
It commits all dirty and staged files, including non-ignored untracked files, in a signed checkpoint before selecting the squash source.
Do not stash changes or use another checkout to omit them.
It creates a signed `chore:` commit and delivers it with a lease-pinned Git
push. GitHub's current repository settings decide whether that push is allowed.

| Step | Action                                                         | Required result                                                                           |
| ---- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 1    | Resolve the default branch and fetch its remote ref.           | Local and remote SHAs are recorded separately.                                            |
| 2    | Commit all dirty and staged files on the local default branch. | The signed checkpoint includes non-ignored untracked files and leaves the worktree clean. |
| 3    | Resolve the published-release boundary.                        | Published commit SHAs stay reachable.                                                     |
| 4    | Preserve local and remote tips in backup refs.                 | Both source tips can be restored.                                                         |
| 5    | Rewrite the local source in a private worktree.                | The new commit is signed and its tree matches the source tree.                            |
| 6    | Push with the captured remote lease.                           | GitHub accepts the ordinary push under the repository's current settings.                 |
| 7    | Verify the delivered SHA.                                      | Remote and local default branches match; this operation changed no settings.              |
| 8    | Remove the completed worktree with the shared cleanup tool.    | Cleanup verifies containment and retains failures.                                        |

## Delivery policy

Do not run dependency updates, formatting, lint, type checks, coverage, or full test suites in this history rewrite.
Track those checks as follow-ups against the delivered SHA.
Fix failures in later commits without delaying the authorized landing.

Keep these safeguards mandatory:

- Resolve the default branch from Git. Never assume its name.
- Use the local default branch as the rewrite source. Do not replace it with `origin/<branch>`.
- Preserve the local and remote source tips before rewriting history.
- Keep every published release commit reachable. Stop when the release boundary cannot be established.
- Sign rewritten commits and verify their exact source tree.
- Use the ordinary lease-pinned push for every repository, including Vowen. Do not change repository settings during a squash.
- Admin settings changes are a separate, explicit operation through `github:admin:push` and its custom-property bypass.
- Verify the delivered remote SHA. This operation changes no repository settings.
- Clean the source worktree only through the shared cleanup tool.

## Recovery

The runner prints backup refs and a recovery command. Use the remote backup that matches the intended source.
Keep both refs when local and remote histories differed.
Do not retry a rejected push until the remote lease and destination are checked again.

## Vowen operation

Run one repository at a time through `scripts/run-skill-vowen.mts`.
Verify each exact delivered SHA before starting its dependent release work.

## Success criteria

- The rewritten commit is signed and has the exact source tree.
- Published release commit SHAs remain reachable.
- The remote default branch matches the delivered SHA. This operation changed no repository settings.
- The local default branch matches the remote branch.
- Cleanup removed only the verified temporary worktree and branch.
