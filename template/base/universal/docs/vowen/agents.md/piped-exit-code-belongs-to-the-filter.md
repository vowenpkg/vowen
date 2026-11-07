# A piped exit code is the filter's, not the command's

`cmd | rg pattern | head` reports `head`'s exit status, not `cmd`'s. The same
trap fires in a background task whose command ends in a pipe: a "completed
(exit code 0)" notification can describe a filter that ran fine on a command
that failed or never finished.

## The rule

- **Never read a pipeline's exit code as the first command's verdict.** The
  `$?` (or task-runner exit code) belongs to the last command; a non-zero
  failure upstream is invisible unless the pipeline itself says otherwise.
- **Capture the real status durably, then read that:**
  `cmd > log 2>&1; echo "EXIT=$?" >> log` - then grep/read the log, never the
  shell's `$?` after a pipe. `set -o pipefail` or `PIPESTATUS` are the
  in-shell alternatives.
- **A truncated tail is the same family of mistake** - piping a long run
  through `tail`/`head` silently drops every line before the window, which is
  why `no-tail-install-out-guard` blocks a bare `pnpm install | tail -N`.
- **This applies to task notifications too** - a background task whose
  command string ends in a pipe reports the pipeline's exit code, not the
  real command's.

## Why

The trap fired twice in one session: once masking whether a benchmark had
actually executed, once against a full Rust test suite whose real result sat
unread in the log while a downstream filter reported success. Neither case
needed a bug in the command itself - the exit code was never the command's
to begin with.
