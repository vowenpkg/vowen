---
name: gh-stack
description: Runs gh stack for dependent PRs and preview feedback.
user-invocable: true
allowed-tools: AskUserQuestion, Bash(gh:*), Bash(git:*), Read
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: 'true'
---

# gh-stack

Use GitHub's private-preview Stacked PRs feature to split one change into a
linear chain of focused pull requests. Each branch is one review layer and
targets the branch directly below it; the bottom branch targets trunk.

Keep one stack in one dedicated checkout. Branches and remote stack state can
collide across worktrees, so never operate on the same stack concurrently.

## 1. Pass the preflight

Run `git --version`, `gh --version`, `gh auth status`, and `gh stack --version`
in order, and stop on the first failure. Read
[reference.md](reference.md)'s "Preflight requirements" section for the full
version/auth requirements and the `rerere` setup needed before the first stack
operation in a session.

## 2. Design the stack before editing

Write the branch chain from trunk to top. Put foundations low and dependents
high:

```text
main -> data-model -> api -> ui -> integration-tests
```

Each layer must be independently reviewable, have one concern, and pass its
relevant checks. Use a separate stack for unrelated work. Confirm the intended
trunk, remote, branch names, and layer boundaries before creating branches.

## 3. Use only non-interactive commands

Supply every argument that avoids a prompt or TUI:

```bash
gh stack init --base main data-model
# Commit the data-model layer, then add and commit each dependent layer.
gh stack add api
gh stack add ui
gh stack view --json
gh stack submit --auto --remote origin
```

Rules:

- Pass explicit branch names to `init`, `add`, and `checkout`.
- Use surgical `git add <paths>` plus normal `git commit`; never default to
  `gh stack add -A` or a repository-wide stage.
- Pass `--auto` to `submit` and `--remote <name>` when remote choice is not
  unambiguous.
- Never invoke interactive `modify`, `switch`, bare `view`, bare `checkout`, or
  a prompt-producing form of `submit` from an agent session.
- Immediately before `submit`, show and confirm the stack order, base branch,
  remote, and PR readiness. PR creation and pushes are public mutations.
- Verify every mutation with `gh stack view --json` and the repo's relevant
  checks. Do not infer success from exit code alone when output says a sync was
  aborted.

## 4. Update the correct layer

When review feedback belongs in a lower layer, check out that branch, commit
the fix there, then run `gh stack rebase --upstack` so every dependent layer
receives it before re-submitting. Never put the fix on a branch merely because
it is already checked out. Read [reference.md](reference.md)'s "Change a
middle layer" and "Conflict recovery" sections for the full worked steps and
the rebase-conflict recovery procedure before doing this.

## 5. Report private-preview problems well

Treat a repeatable gh-stack defect as useful preview feedback: reproduce it,
sanitize a report, get explicit approval on the exact public text, then run
`gh stack feedback "<title>"`. Never work around a preview bug silently and
lose the reproduction. Read [reference.md](reference.md)'s "Report a
private-preview defect" and "Preview feedback template" sections for the full
procedure before drafting one.

## 6. Merge a stack

GitHub's asynchronous stack merge API merges the selected PR and its open
downstack PRs. It does not merge PRs above the selected one. Review the full
prefix from the stack trunk through the selected PR before submitting it.

Use `pnpm run pr:care merge-plan <number> --repo <owner/name>` to inspect the
prefix. Submit with `pnpm run pr:care merge <number> --repo <owner/name>
--expected-head <sha> --merge-method <method>`. The executor checks every open
PR in the prefix, refreshes stack heads and bases before submission, uses the
Fnox-managed credential, sets `merge_action: "default"` and
`bypass_rules: false`, and returns GitHub's request UUID. Read the result with
`pnpm run pr:care merge-status <number> --repo <owner/name> --uuid <uuid>`.
An `enqueued` response means GitHub accepted the request; it does not mean the
stack merged. Stop if a head or base changed.

## Completion criterion

The stack order matches its dependency order; every layer is focused and
verified; local branches, PR bases, and GitHub's stack agree; no command waited
for interactive input; and any reproducible preview defect has a sanitized,
approved feedback draft or discussion link.
