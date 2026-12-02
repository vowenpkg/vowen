# no-pr-from-default-branch-guard

This global PreToolUse Bash hook blocks each parsed `gh pr create` or
`gh pr new` command whose source is a default branch. The rule has no bypass.

## What it catches

- An inferred source of `main`, `master`, or the resolved `origin/HEAD` branch.
- Explicit source forms such as `--head owner:main`, `-Hmaster`, and
  `--head=owner:refs/heads/main`.
- A missing, detached, or opaque source branch.
- An unsafe second creation command after a safe first command.
- A creation command after top-level `cd` changes.
- `gh` global repository options, including `-R owner/repo` and
  `--repo=owner/repo`.

The shared shell parser identifies command segments and preserves their order.
The guard applies top-level `cd` changes before it resolves an inferred head.
The shared `gh` parser skips global options before it reads `pr create`.

## Why

A PR source must be a verified feature branch. The separate
`no-pr-from-default-checkout-guard` checks the checkout that runs the command.
This guard checks the source that GitHub will use.

## Universal

The guard runs in vowen and non-vowen repositories through `global: true`.

## Skipped scenarios

- An explicit feature source, including owner-qualified forms.
- An inferred feature source from the effective checkout.
- Any base branch, including `main` and `master`.
- Read-only commands such as `gh pr view` and `gh pr create --help`.
- Quoted prose that contains the text `gh pr create`.

## Supported command surface

The guard inspects direct `gh pr create` and `gh pr new` shell invocations.
It does not interpret commands inside `bash -c`, script files, or other opaque
shell wrappers. It does not cover direct pull-request creation through
`gh api`, `curl`, an SDK, or another client.

## Exit codes

- `2` - blocked because the source is default or cannot be verified.
- `0` - allowed because no creation occurs or the source is a verified feature
  branch.
