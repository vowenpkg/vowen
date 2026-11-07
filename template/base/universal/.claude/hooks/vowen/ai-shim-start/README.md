# ai-shim-start

**Type:** SessionStart hook (NUDGE - informational, never blocks).

## What it does

Starts the Codex shim on port 8081 and the Claude Code shim on port 8082.
These loopback services provide the `/v1/chat/completions` API for their CLI tools.
The hook resolves both launch files through the canonical shim path module.
Missing or unreadable launch files produce an immediate notification without a network probe or launch attempt.

Both services share a 300ms readiness budget, including initial probes and polling.
Each probe allows at most 75ms and requires HTTP success plus `status: "ok"` and `authStatus: "ok"`.
The hook starts a service only after a refused connection.
A live service with degraded health or a timed-out probe produces a notification without another launch attempt.

A launch attempt that remains unconfirmed at the deadline reports that status.
The hook closes probe connections and clears probe timers when each probe finishes.
Service startup can continue after the hook returns.

## Bypass

None. The hook can start local services and print notifications, but it cannot block the session.
