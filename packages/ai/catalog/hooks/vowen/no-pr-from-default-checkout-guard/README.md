# no-pr-from-default-checkout-guard

PreToolUse Bash hook (blocking, exit 2) that HARD-BLOCKS `gh pr create` /
`gh pr new` when its resolved PR source is a default branch. An explicit
`--head` selects the source branch; otherwise `gh` uses the current branch.

## What it catches

- `gh pr create` whose inferred or explicit source is `main`, `master`, or the
  resolved default branch.
- The sibling `no-pr-from-default-branch-guard` validates an explicit `--head`
  against the default-branch rule and one-commit PR rule.

The current branch and default are resolved with `git-branch.mts`'s shared
helpers (`currentBranch` via `git symbolic-ref`, `resolveDefaultBranch` via
`origin/HEAD` → `main` → `master`). Detection of `gh pr create` is **AST-based**

- the shell-quote-backed `shell-command.mts` parser, not regex - so `&&` chains,
  quoting, `$(…)` substitution, and a literal `"gh pr create"` inside a `grep`
  string are all handled correctly. `gh repo create` does not match - the verb must
  be `pr create` / `pr new`.

## Why

The PR source must be a topic branch. This guard resolves the source from
`--head` or the current branch; its sibling checks the selected head and commit
count.

## Universal

Fires in NON-vowen repos too - the motivating incident was a PR opened against
an external repo. It is not gated on vowen membership.

## Skipped scenarios

- The current checkout is on a topic branch.
- The current checkout is on its default branch and `--head` names a topic branch.
- Any non-`gh` Bash command, or a `gh` subcommand other than `pr create`/`pr new`.
- The current branch / default cannot be resolved (fails open, no block).

## Bypass

Type `Allow pr-create bypass` in a recent message. The same phrase clears the
other bypassable checks on this `gh pr create` operation.

## Exit codes

- `2` - blocked: `gh pr create` would use the default branch as its source.
- `0` - allowed (topic source branch, not a `gh pr create`, unresolvable state,
  or the bypass phrase is present).
