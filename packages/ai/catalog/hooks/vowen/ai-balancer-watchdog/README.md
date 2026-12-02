# ai-balancer-watchdog

Revives the ai-balancer proxy mid-session, on `UserPromptSubmit`.

## Why this event

Every other balancer starter is `SessionStart`-only, so a proxy that dies part
way through a session stays dead for the rest of it. The session keeps pointing
`ANTHROPIC_BASE_URL` at `http://localhost:7778`, and every request fails with
`ConnectionRefused` - which reads as a Claude Code outage rather than a local
daemon that exited.

`UserPromptSubmit` is the only event that can fix it:

| Event                        | Why not                                                                   |
| ---------------------------- | ------------------------------------------------------------------------- |
| `PreToolUse` / `PostToolUse` | A refused connection produces no tool call, so neither fires.             |
| `Stop`                       | Runs after the turn has already failed.                                   |
| `SessionStart`               | Already covered by `ai-balancer-proxy-start`; it cannot help mid-session. |
| **`UserPromptSubmit`**       | Runs on the path TO the API call - the one moment a heal still helps.     |

## Cost

One loopback probe per prompt: roughly a millisecond when the balancer is up,
and less when it is down, because a closed port refuses immediately rather than
waiting out a timeout.

## Behaviour

- Silent when the balancer is healthy. A line per prompt would be noise.
- Spawns the proxy detached and polls to the shared health budget when it is not.
- Nudges once, and never blocks, when it cannot be revived - a dead balancer
  costs the offload, not the turn.
- Carries `AI_BALANCER_PRIMARY_PROVIDER` into the spawn via the shared
  `ensureBalancerHealthy`, so a revived proxy runs as the provider the operator
  configured rather than falling back to the rung policy.

## Switching it off

| Variable                   | Effect                                                                          |
| -------------------------- | ------------------------------------------------------------------------------- |
| `AI_BALANCER_ENABLED=0`    | Whole balancer setup off; nothing to heal, so the watchdog stands down with it. |
| `AI_BALANCER_WATCHDOG=off` | Keeps the SessionStart start, drops the per-prompt probe.                       |
