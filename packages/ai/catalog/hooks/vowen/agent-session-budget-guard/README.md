# agent-session-budget-guard

This PreToolUse guard limits companion work to one minute. It requires a
foreign companion session ID and a transcript path that the corresponding
parent tool can produce. An environment variable alone does not identify a
companion. Missing or unreadable transcript paths fail open.

The first eligible call records a start time. After the budget expires, the
guard blocks calls covered by its work-tool matcher and asks the companion
to hand sustained work to a full agent session. Other tools remain available.
See `COMPANION_HARNESSES` and `hook.matcher` in `index.mts` for the supported
parent tools and matched calls.

- Bypass (user types it in a turn): `Allow agent-long-session bypass`
- Marker store: `.cache/vowen/socket-codex-session/<id>.json` (untracked)
- Motivation: a runaway multi-hour companion once looped `land-work`/`cover` and
  monopolized the shared checkout. See CLAUDE.md → parallel-sessions.
