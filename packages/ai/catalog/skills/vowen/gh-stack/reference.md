# gh-stack command and recovery reference

Read this file when creating a stack, changing a middle layer, recovering from
an error, or drafting preview feedback. The extension is evolving; prefer
`gh stack <command> --help` when installed behavior differs from this reference.

## Preflight requirements

Run every command and stop on the first failure:

```bash
git --version
gh --version
gh auth status
gh stack --version
```

<details>
<summary><b>The five requirements each command proves</b> - version floors, keyring-stored auth, the pinned extension, and the private-preview flag that exits 9</summary>

Require:

- Git **2.20 or later**.
- GitHub CLI (`gh`) **2.0 or later**.
- An active, authenticated GitHub account. Vowen machines must report keyring
  storage; never move a token into an environment variable or command line.
- The `github/gh-stack` extension at the version pinned by
  `external-tools.json`. If missing or stale, install the pin with
  `gh extension install github/gh-stack --force --pin v<VERSION>`.
- Stacked PRs enabled for the target repository. This is a private-preview
  feature; exit code 9 means it is unavailable, so stop rather than falling
  back to ordinary PRs without the user's direction.

</details>

Before initializing a stack, make conflict handling non-interactive:

```bash
git config rerere.enabled true
```

Re-check `gh stack <command> --help` before using a destructive or unfamiliar
command because the extension is still in preview.

## Mental model

```text
main
└── data-model       PR base: main
    └── api          PR base: data-model
        └── ui       PR base: api
```

The bottom is closest to trunk. The top is furthest away. `up` moves away from
trunk; `down` moves toward it. A change needed by multiple layers belongs in the
lowest layer that owns that concern.

## Non-interactive command table

<details>
<summary><b>Agent-safe command table</b>: init, add, view, submit, push, sync, prune, rebase and its continue/abort, navigation, checkout, link, unstack, feedback</summary>

| Goal                          | Agent-safe command                                                  |
| ----------------------------- | ------------------------------------------------------------------- |
| Create a stack's bottom layer | `gh stack init --base <trunk> <bottom>`                             |
| Adopt existing branches       | `gh stack init --base <trunk> <bottom> ... <top>`                   |
| Add a top layer               | `gh stack add <branch>`                                             |
| Inspect state                 | `gh stack view --json`                                              |
| Create or update PRs          | `gh stack submit --auto --remote <remote>`                          |
| Push without creating PRs     | `gh stack push --remote <remote>`                                   |
| Fetch, rebase, push, and sync | `gh stack sync --remote <remote>`                                   |
| Prune merged local branches   | `gh stack sync --prune --remote <remote>`                           |
| Rebase all layers             | `gh stack rebase --remote <remote>`                                 |
| Rebase current layer upward   | `gh stack rebase --upstack --remote <remote>`                       |
| Continue a conflict           | `gh stack rebase --continue`                                        |
| Abort a conflict              | `gh stack rebase --abort`                                           |
| Navigate                      | `gh stack up`, `down`, `top`, `bottom`, or `trunk`                  |
| Check out known state         | `gh stack checkout <branch-or-pr-number>`                           |
| Link existing branches or PRs | `gh stack link --base <trunk> --remote <remote> <bottom> ... <top>` |
| Remove local tracking only    | `gh stack unstack --local`                                          |
| Open the feedback form        | `gh stack feedback "<title>"`                                       |

</details>

Never run these agent-side because they open a prompt or TUI:

- `gh stack modify`
- `gh stack switch`
- `gh stack view` without `--json`
- `gh stack checkout` without an argument
- `gh stack submit` without `--auto`
- `gh stack init` or `gh stack add` without explicit branch names

`gh stack unstack` without `--local` also changes GitHub state. Use it only
after showing the effect and receiving explicit approval.

## Create a stack

<details>
<summary><b>Full create sequence</b>: status and remote checks, <code>gh stack init</code>, then a commit per layer before <code>gh stack add</code> creates the next, ending in <code>submit --auto</code> and <code>view --json</code></summary>

<!-- code-is-law: allow-shell -->
```bash
git status --short --branch
git remote -v
gh stack init --base main data-model

# Build and commit the foundation first.
git add packages/example/src/model.mts packages/example/test/model.test.mts
git commit -m "feat(example): add the data model"

# Only then create the dependent API layer.
gh stack add api
git add packages/example/src/api.mts packages/example/test/api.test.mts
git commit -m "feat(example): add the API layer"

# Add the UI after its API dependency is committed.
gh stack add ui
git add packages/example/src/ui.mts packages/example/test/ui.test.mts
git commit -m "feat(example): add the UI layer"

gh stack submit --auto --remote origin
gh stack view --json
```

</details>

Pass multiple branches to `init` only when adopting an existing, already
ordered branch chain. For new work, create and commit one layer before adding
the next so each child starts from the correct parent tip.

Before `submit`, verify that each branch contains only its intended delta:

```bash
git log --oneline --decorate --graph --all
git diff <parent-branch>...<layer-branch> --stat
```

New PRs are drafts unless `--open` is supplied. Use `--open` only when the user
wants every submitted layer ready for review.

## Change a middle layer

```bash
gh stack checkout api

# Edit, test, and stage only the API concern.
git add packages/example/src/api.mts packages/example/test/api.test.mts
git commit -m "fix(example): validate API input"

gh stack rebase --upstack --remote origin
gh stack submit --auto --remote origin
gh stack view --json
```

Do not put the API fix on the UI branch merely because that branch was already
checked out. It would pollute the UI PR and leave the API PR incomplete.

<details>
<summary><b>The five-step routine for a lower-layer fix</b> - check the branch out, commit the smallest change there, rebase upstack, re-run the affected checks, verify the JSON view</summary>

Quick checklist for feedback that belongs in a lower layer:

1. Navigate down or check out that branch explicitly.
2. Make and commit the smallest cohesive change there.
3. Run `gh stack rebase --upstack` so every dependent layer receives it.
4. Re-run affected checks, then `gh stack push --remote origin` or
   `gh stack submit --auto --remote origin`.
5. Verify the JSON view.

</details>

On a rebase conflict, resolve only the reported files, stage them surgically,
then run `gh stack rebase --continue`. If intent is unclear, run
`gh stack rebase --abort` and report the blocker. Never replace this recovery
with an ad hoc force-push. See "Conflict recovery" below for the full
exit-code-3 procedure.

## Sync and prune

Use `gh stack sync --remote origin` for routine synchronization. It fetches,
fast-forwards trunk, sync-rebases layers, pushes branches atomically, and
reconciles PR state.

Use `--prune` only after checking that merged branches have no uncommitted or
unpushed work. A successful command can still report `Sync aborted` when local
and remote stack structures diverge; treat that message as a failure requiring
human direction.

## Conflict recovery

For exit code 3:

```bash
git status --short
rg -n '^(<<<<<<<|=======|>>>>>>>)' <reported-files>

# Resolve the files, then stage only those files.
git add <resolved-files>
gh stack rebase --continue
```

Repeat if another layer conflicts. If ownership or intent is unclear:

```bash
gh stack rebase --abort
```

Confirm that every branch returned to its pre-rebase SHA. Do not use a bare
force-push as conflict recovery.

## Exit codes

| Code | Meaning                             | Response                                                |
| ---- | ----------------------------------- | ------------------------------------------------------- |
| 0    | Command completed                   | Inspect output and JSON state before continuing.        |
| 1    | Generic Git or push failure         | Read stderr; preserve the working tree.                 |
| 2    | Not in a stack or object not found  | Inspect state; initialize only if intended.             |
| 3    | Rebase conflict                     | Resolve and continue, or abort.                         |
| 4    | GitHub API failure                  | Check authentication and retry once.                    |
| 5    | Invalid arguments or stack position | Correct the invocation or navigate to the top.          |
| 6    | Branch belongs to multiple stacks   | Check out an unambiguous branch.                        |
| 7    | Rebase already in progress          | Continue or abort the existing rebase.                  |
| 8    | Stack state is locked               | Ensure no other gh-stack process is active, then retry. |
| 9    | Stacked PRs unavailable             | Stop; the repository is not enabled for the preview.    |

## Report a private-preview defect

Treat a repeatable gh-stack defect as useful preview feedback:

1. Check `gh stack <command> --help` and reproduce once with the smallest safe
   stack. Record the exact command, exit code, expected behavior, actual
   behavior, and recovery outcome.
2. Capture `git --version`, `gh --version`, `gh stack --version`, OS, and a
   sanitized `gh stack view --json` when available.
3. Search the [gh-stack discussions](https://github.com/github/gh-stack/discussions)
   and its Feedback category. Add to an existing report when it matches.
4. Draft a compact title and body using the template below. Remove private
   repository names, branch names, URLs, tokens, customer data, commit
   contents, and unrelated logs.
5. Show the exact public text and obtain explicit approval before posting.
6. After approval, run `gh stack feedback "<title>"` to open GitHub's feedback
   form, or post through an approved GitHub surface. Opening the form does not
   submit it; confirm the final body and submission state.

Do not silently work around a preview bug and lose the reproduction. Recover
the user's stack first, then preserve a sanitized report.

## Preview feedback template

<details>
<summary><b>Report skeleton</b>: Summary, Expected, Actual, Reproduction, Environment, Recovery, with credentials never pasted in</summary>

```markdown
## Summary

One sentence describing the gh-stack behavior that blocked or surprised us.

## Expected

What should have happened.

## Actual

What happened, including the exact sanitized error and exit code.

## Reproduction

1. Repository shape and stack order using generic branch names.
2. Exact commands in order.
3. The smallest input needed to reproduce.

## Environment

- OS:
- Git:
- GitHub CLI:
- gh-stack:
- Authentication method: keyring (never include credentials)

## Recovery

Whether abort/continue restored the stack and any state that remained changed.
```

</details>

Search and post in GitHub's
[gh-stack discussions](https://github.com/github/gh-stack/discussions), using
the Feedback category for bugs or workflow problems and Q&A for usage questions.
The built-in `gh stack feedback "<title>"` command opens that feedback flow.

## Current product boundaries

- Stacks are linear; one branch cannot have multiple child layers in one stack.
- The target repository must be enrolled in the private preview.
- `submit --auto` derives PR text from commits and branch names. Edit PR text
  afterward when a clearer public explanation is needed.
- GitHub provides an asynchronous API for merging a stack prefix. Use the
  procedure in `SKILL.md`; a normal PR merge or auto-merge does not merge the
  stack.
- Concurrent worktrees can contend over branches and remote stack state. Keep
  one operator and one dedicated checkout per stack.

Primary references:

- [GitHub Stacked PRs](https://github.github.com/gh-stack/)
- [CLI command reference](https://github.github.com/gh-stack/reference/cli/)
- [Feedback discussions](https://github.com/github/gh-stack/discussions/categories/feedback)
