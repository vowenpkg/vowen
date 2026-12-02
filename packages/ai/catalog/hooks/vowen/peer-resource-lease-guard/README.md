# peer-resource-lease-guard

Refuses to destroy a worktree, or drive a git sequencer, that a live peer
session holds a lease on.

## The failure this prevents

In one day, six worktrees were deleted out from under running processes. Every
one surfaced the same way: not as a permission error or a git complaint, but as

```
Error: ENOENT: process.cwd failed with error no such file or directory,
the current working directory was likely removed
```

That message arrives from whatever happened to touch the filesystem next, so it
names the victim rather than the cause. Three full test sweeps died this way,
and each looked like a hang: vitest's workers had lost their cwd, the parent
kept waiting, and the run sat at 0% CPU for an hour before anyone checked.

Separately, an interactive rebase sat parked on `refs/heads/main` for twelve
minutes. Two sessions found it, both correctly refused to clear someone else's
sequencer, and neither could tell whose it was. It belonged to a third session
and was still advancing.

## What it gates

- `rm -rf <path>` and `git worktree remove <path>` against a leased worktree.
- `git rebase --abort|--continue|--skip` against a sequencer another live actor
  started.

A lease on an ancestor covers everything beneath it: deleting a worktree's
subdirectory destroys the worktree just as surely as deleting its root. The
prefix test is separator-aware, so `/tmp/wh-example-2` is not covered by a
lease on `/tmp/wh-example`.

## Abandoned is not blocked

An expired lease, or one whose pid is gone, reads as `abandoned` rather than
`held-by-peer`. The guard lets it through, and the lease still records who took
it. That is exactly the state the parked rebase was in: the useful answer was
never "refuse", it was "this belongs to session X".

## The escape

The operator naming the resource's basename in a turn they typed. Read through
`readHumanUserText`, so a peer cannot authorise destroying their own worktree.

Bypass phrase: `Allow peer-resource-lease bypass`.
