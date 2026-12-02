# no-stdin-flag-without-input-guard

Blocks a command that tells a tool to read its operands from stdin while giving
it no stdin to read.

## Trigger

PreToolUse on `Bash`. Fires when a pipeline stage carries a read-from-stdin flag
(`--stdin`, `--stdin-paths`, `--files-from=-`, `--files0-from=-`) and that stage
receives no pipe, no `<` redirect, and no heredoc.

## Why

Such a tool does not fail. It waits, holding the turn open until a wall-clock
budget kills it.

Measured: `git check-ignore --stdin` inside a vowen check ran ten minutes and
produced nothing. A gate that hangs is worse than one that is absent, because
it stalls every push while naming no reason, and the log reports a timeout
rather than a defect.

## Fix

Pass the operands as arguments, batching a long list to stay under `ARG_MAX`.
That also removes the pipe-buffer limit that made stdin look attractive.

Feeding stdin is equally accepted: a pipe, a `<` redirect, or a heredoc all
satisfy the guard.

## Bypass

None. Either feed stdin or pass arguments; both are one edit away.
