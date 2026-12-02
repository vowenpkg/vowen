# stale-log-read-nudge

Nudges when a command hunts for failures inside a `.log` file older than two
minutes.

## Trigger

PreToolUse on `Bash`. Needs all three:

- the command names a `.log` path,
- it carries a failure-hunting word (`error`, `fail`, `✖`, `×`),
- that log's mtime is past `STALE_AFTER_MS`.

Reading a log is normal and fires nothing on its own.

## Why

A batch run's log is a photograph. In a checkout other actors write to, it is
stale the moment it prints, so a lint or type failure captured there may
describe a mid-write state that no longer exists.

Measured: four times in one session, a failure read from a full-run log sent an
agent to "fix" code that already passed. Each time, re-running the one file
reported green. The waste is not the reading, it is the edit that follows: a
change nothing asked for, which can break what was already correct.

## Fix

Re-run the single file before editing what the log blames. `pnpm run lint
<path>` and `pnpm test <path>` both answer in seconds and reflect the tree as
it is now.

## Bypass

None needed. It never blocks, and the log may well be current: the reader is
better placed than a timestamp to judge.
