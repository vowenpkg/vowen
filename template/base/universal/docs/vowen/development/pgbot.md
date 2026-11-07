# PostgreSQL diagnostics with pgbot

`pgbot` reads PostgreSQL statistics and exposes diagnostics through MCP. It requires
PostgreSQL; it does not inspect SQLite databases.

## Install

Run from a keel repository root:

```sh
pnpm run setup:pgbot
```

The installer verifies the pinned release archive and places the binary in the
keel rack. Normal keel setup does not install `pgbot`.

## Connect

`pgbot` is absent from the default MCP configuration. Its tool definitions add no
model context until you connect it. Its deterministic MCP tools require no model
API key.

Supply `POSTGRES_URL` or `DATABASE_URL` through your process environment or
keychain integration. `POSTGRES_URL` takes precedence. Use a PostgreSQL monitoring
role with `pg_monitor` and no write grants. Keep credentials out of command
arguments and committed configuration.

From a keel repository root, register the launcher in your MCP client:

```sh
codex mcp add keel-pgbot -- sh .config/vowen/mcp/launch-node.sh scripts/vowen/mcp/pgbot/run.mts
```

The launcher runs the installed binary as `pgbot mcp`. Installation is separate
so installer output cannot enter the MCP protocol stream. A database connection
is needed when a diagnostic tool runs; tool discovery works without one.

To disconnect it:

```sh
codex mcp remove keel-pgbot
```

For a client that accepts a command and arguments, use `sh` with
`.config/vowen/mcp/launch-node.sh` and `scripts/vowen/mcp/pgbot/run.mts` as arguments.
Launch from the keel repository root. For a terminal protocol client, run
`pnpm run mcp:pgbot`.

## Requirements

PostgreSQL 16–18 is fully supported by `pgbot`; PostgreSQL 14–15 support is
best-effort. Query statistics require `pg_stat_statements`. Index recommendations
also require `hypopg` and PostgreSQL 16 or later.

`pgbot` stores diagnostic history locally.

See the [upstream documentation](https://github.com/pgrundev/pgbot#readme) for
database role setup and diagnostic details.
