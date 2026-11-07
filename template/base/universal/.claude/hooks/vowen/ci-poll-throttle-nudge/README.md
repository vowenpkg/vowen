# ci-poll-throttle-nudge

**Type:** PreToolUse hook (NUDGE - informational, never blocks).

## What it does

Catches a tight CI-status polling loop: `gh api .../actions/runs/<id>`, or
`gh run view`/`gh run watch`, fired several turns in a row. A session once
spent about two hours polling a CI run every few minutes for a commit a live
peer session authored, with no user direction to babysit it. This surfaces
the pattern before it repeats: read the session's own shell command invocations
(`sessionShellCommandInvocations`) and count the consecutive poll-shaped calls
immediately before the one about to run.

## Trigger

Fires when the current command is a CI-status poll AND at least
`POLL_STREAK_THRESHOLD` (3) of the immediately preceding session shell
invocations were also polls, with no non-poll command breaking the streak in
between. So this would be the 4th+ consecutive poll.

Whether the polled run belongs to this session's own work is not checked -
that needs a `git log`-style lookup this hook does not perform, to keep the
check pure and cheap. The nudge asks for a concrete work step before another
poll: run a focused local check, diagnose and fix a failure, or continue
independent work in parallel. Drop runs outside your task unless the operator
asked you to watch them. Confirm the exact pushed SHA before finishing.

## Bypass

None - it only prints informational text and cannot block or mutate anything.
