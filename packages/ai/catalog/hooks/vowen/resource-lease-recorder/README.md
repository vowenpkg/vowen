# resource-lease-recorder

Writes the ownership that `peer-resource-lease-guard` reads. It never blocks
anything.

## What it records

- A **worktree** lease when `git worktree add` succeeds and the directory
  exists, released on `git worktree remove`.
- A **git-sequencer** lease whenever `.git/rebase-merge`, `.git/rebase-apply`,
  or `.git/MERGE_HEAD` is present after a command, released once they are gone.

Both carry the recording process's pid, so a crashed session's lease reads as
`abandoned` immediately rather than waiting out the hour-long TTL.

## Why the sequencer lease is checked every time

A rebase can begin, advance, and finish across many commands, and no single one
of them announces it. Checking for the sequencer directory after each Bash call
means the lease appears as soon as one exists and clears as soon as it does
not, without trying to parse which git invocation started it.

That matters because the observed incident was a rebase two sessions found
mid-flight: both correctly refused to touch someone else's sequencer, and
neither could tell whose it was. A lease answers that question without anyone
having to guess.
