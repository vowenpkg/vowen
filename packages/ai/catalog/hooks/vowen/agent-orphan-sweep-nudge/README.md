# agent-orphan-sweep-nudge

**Type:** UserPromptSubmit hook (NUDGE - never blocks).

## What it does

Reports abandoned agent session trees that hold real memory, and names the
janitor that clears them:

```sh
node .vowen/scripts/agent-orphan-sweep.mts --fix
```

Silent below 1 GB reclaimable (`REPORT_FLOOR_GB`). A clean process table must
not cost a line per prompt.

## Why the leak is invisible

Every vowen AI spawn carries a 120-second timeout, but the timer lives in the
PARENT. When the parent dies first the timer dies with it, and the child is
reparented to init with nothing left to reap it.

From there no layer can detect the problem, because no layer has a dead peer to
observe. The browser's client (an MCP server) is alive, the MCP server's client
(the agent host) is alive, and the agent host is merely idle. Idle is not an
error, so the tree stays resident forever.

Measured in one session: 14 abandoned trees, 120 processes, 10.01 GB. That was
after the host had already been driven into exhaustion and hard-reset once, an
event that erased its own evidence - `vm.swapusage` back to `0.00M` and an
empty jetsam log.

## Why UserPromptSubmit

The leak belongs to no tool call. It is not caused by the command that finally
fails; it is what was already resident when that command ran. `PreToolUse`
blames the wrong thing and `PostToolUse` runs after the damage. This event is
the one moment that sees accumulated state before the next unit of work commits
to it.

## Why a nudge and not a sweep

Killing processes is not something a hook should do behind the operator's back
on every prompt. The selection is a heuristic, and a wrong kill costs work. The
hook reports; the operator, or an agent reading the nudge, runs the sweep.

## Relationship to the other memory hooks

- `memory-pressure-guard` - PreToolUse. Refuses to START a heavy command when
  the counted toolchain already holds three quarters of RAM, or 2 GB is in
  swap. Preventive and forward-looking.
- `stale-process-sweeper` - Stop-time reaper for orphaned build and test
  workers, matched by pattern.

This hook covers what neither sees: a whole session TREE, reparented to init,
matching none of the worker patterns and resident long before the next heavy
command runs. It is also the only one of the three whose subject is outside
`memory-pressure-guard`'s counted toolchain, since a browser or MCP server is
deliberately not in that allowlist.

## Turning it off

Set `VOWEN_ORPHAN_SWEEP_NUDGE` (`ORPHAN_SWEEP_NUDGE_ENV`) to disable it. There
is no bypass phrase, because the hook never blocks.
