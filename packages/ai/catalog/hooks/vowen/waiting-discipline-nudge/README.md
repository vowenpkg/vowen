# waiting-discipline-nudge

PreToolUse Bash hook. Nudges remote CI wait commands toward background
execution and flags foreground commands that block on a long `sleep` - bare,
or chained with a poll like `sleep 540 && gh api …/runs` - while the silence
can still be avoided. This is advisory behavior for Bash-adapted tools.

## The rule

1. Start `pnpm run ci:gates --remote`, `gh run watch`, and
   `gh pr checks --watch` or `-w` once in the background. Keep the returned
   handle and continue independent work. Read the final result and confirm its
   exact head before dependent merge or publication. Do not promise completion
   notices unless the harness provides them.
2. When polling is genuinely required because nothing notifies, cap each
   silent interval at 60-90s and emit an interim one-liner every cycle: what
   changed, what is still pending.
3. Status updates name concrete progress, a result count or a last-activity
   age, never a bare "still running".

## What it detects

Foreground remote waiter commands `pnpm run ci:gates --remote`,
`gh run watch`, and `gh pr checks --watch` or `-w` receive a nudge to background
them. One-shot `gh run view` and `gh pr checks` status queries remain allowed.
A `Bash` command whose longest single `sleep` invocation totals
`WAIT_SLEEP_NUDGE_SECONDS` (120 seconds) or more also receives a nudge.
Detached remote waiters receive an immediate reminder to continue independent
work.

## Verdict

This hook notifies and never blocks. Its long-sleep reminder shares
`WAITING_DISCIPLINE_GUIDANCE` with `long-running-task-nudge` through
`_shared/waiting-discipline.mts`. Remote CI reminders are defined separately
in `index.mts`.

See [`long-running-tasks`](../../../../../template/base/universal/docs/vowen/agents.md/long-running-tasks.md)
and [`judgment-and-self-evaluation`](../../../../../template/base/universal/docs/vowen/agents.md/judgment-and-self-evaluation.md).
