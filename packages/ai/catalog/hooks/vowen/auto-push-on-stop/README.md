# auto-push-on-stop

Pushes signed default-branch commits from the primary checkout after verifying repository admin permission.

Before the admin push starts, the hook stores a SHA-bound follow-up receipt. It updates the receipt with the delivery and protection status. The receipt remains until remote CI passes for the exact SHA. Run `pnpm run ci:gates --remote` to verify it.

## What it does

At `Stop`, on the default branch of a primary checkout:

- **Pending verification** - requires the CI verification pass across turns; each SHA remains tracked until CI passes or a later branch revision supersedes it.
- **Nothing to push or verify** - silent.
- **Fast-forward available with verified admin permission** - pushes, then requires CI verification.
- **Push refused** - when the receipt confirms no delivery and restored protections, reports it and pushes the commits to a durable `wip/` backup ref. The pre-push gate recognizes that namespace and runs the safety scans while skipping the quality gates.
- **Push outcome unknown** - keeps the SHA receipt and reports the delivery and protection state. It does not report the commit as local-only.
- **Diverged** (ahead _and_ behind) - reports the divergence and takes the same backup.

## What it does not do

- **Never force-pushes the branch.** Only the `wip/` backup ref is
  force-updated, and only with `--force-with-lease`; the session id in its name
  means nothing else writes it.
- **Never runs in a linked worktree, or off the default branch.**
- **Never competes with another runner.** It stands down when a push is already
  claimed.

## Related

- `auto-land-on-stop` - creates the commits this hook pushes.
- `auto-land-on-edit` - the same landing engine per edit, shrinking the
  uncommitted window.
