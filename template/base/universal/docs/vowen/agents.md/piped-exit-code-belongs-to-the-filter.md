# A piped exit code is the filter's, not the command's

`cmd | rg pattern | head` reports `head`'s exit status, not `cmd`'s. The same
trap fires in a background task whose command ends in a pipe: a "completed
(exit code 0)" notification can describe a filter that ran fine on a command
that failed or never finished.

Never pipe a test, check, build, or CI run into `tail` or `head`. The test
process can fail while the filter exits successfully, and the shortened output
can hide the actual failure. Let the command print its full output. If it is
too long, capture it to a log, preserve the command's status, then inspect the
log:

```sh
if pnpm test >test.log 2>&1; then status=0; else status=$?; fi
cat test.log
exit "$status"
```

## The rule

- **Never read a pipeline's exit code as the first command's verdict.** The
  `$?` (or task-runner exit code) belongs to the last command; a non-zero
  failure upstream is invisible unless the pipeline itself says otherwise.
- **Capture the real status durably, then read that:**
  `cmd > log 2>&1; echo "EXIT=$?" >> log` - then grep/read the log, never the
  shell's `$?` after a pipe. `set -o pipefail` or `PIPESTATUS` are the
  in-shell alternatives.
- **Never truncate a gate's output** - piping a test, check, build, install, or
  CI run through `tail`/`head` can hide failures and makes the pipeline report
  the filter's status. The `no-tail-install-out-guard` blocks protected
  commands piped into either filter.
- **This applies to task notifications too** - a background task whose
  command string ends in a pipe reports the pipeline's exit code, not the
  real command's.

## Why

The trap fired twice in one session: once masking whether a benchmark had
actually executed, once against a full Rust test suite whose real result sat
unread in the log while a downstream filter reported success. Neither case
needed a bug in the command itself - the exit code was never the command's
to begin with.
