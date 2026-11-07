# memory-pressure-guard

**Type:** PreToolUse hook (guard).

This hook delays a memory-heavy command when current host pressure or measured
host headroom cannot support it. It also delays work when the current agent
toolchain subtree exceeds its resident-memory ceiling.

The hook reads host pressure and headroom separately from the current agent
subtree. Occupied swap is diagnostic context. The hook does not add machine
swap to agent RSS or identify sibling terminal trees as one session.

The hook watches `pnpm` build, check, cover, preflight, test, and type scripts,
`pnpm install`, `pnpm exec` toolchain commands, `cargo build`, `git push`, and
direct compiler or test commands. Help, version, and describe requests stay
available. A later heavy command in the same shell chain still receives a
separate check.

The rejection states the process scope, deciding metric, and sensor status.
Run `pnpm run sweep --resources --json` to inspect the current host state.

The guard blocks heavy work when it cannot obtain process or host telemetry.
It allows diagnosis commands so you can inspect and repair the measurement.

## Bypass

`Allow memory-pressure bypass`
