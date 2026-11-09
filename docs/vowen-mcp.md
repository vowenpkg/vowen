# Vowen MCP

The local server follows the [MCP stdio transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports). Start it with `node /absolute/path/to/vowen/dist/bin/vowen-mcp.mjs`. Standard output is reserved for protocol responses; diagnostics use standard error. No SDK or network service is required.

The stdio server lazily starts a per-user daemon that shares its catalog cache
and usage state with the CLI. The daemon stays available until explicitly
stopped with `node /absolute/path/to/vowen/dist/bin/vowen.mjs daemon stop`.
Use `daemon status` and `daemon start` to inspect or start it. IPC uses a
permission-restricted local socket on POSIX and a local named pipe on Windows.
Vowen does not store credentials. FNOX remains the intended credential
authority, and no FNOX adapter is active yet.

Add this entry to an agent client's MCP configuration, replacing the path:

```json
{
  "mcpServers": {
    "vowen": {
      "command": "node",
      "args": ["/absolute/path/to/vowen/dist/bin/vowen-mcp.mjs"]
    }
  }
}
```

Use `--home /private/path` or `VOWEN_HOME` to choose storage. The default is `~/.vowen/state/mcp/`. Directories are private and event files are mode 0600 on POSIX. Atomic event publication avoids overwriting another agent's counts. Prompts, repository paths, source contents, credentials and raw operation IDs are not retained.

This storage holds discovery and usage metadata only. Every inline operation produces project-owned files. Those files have no runtime dependency on the MCP server, its state directory or the Vowen checkout; projects do not form a synchronized group.

The tools are:

- `discover_contexts`: scan for npm, Rust, Go, and C++ package markers, workspace roots, and nested repositories without writing config or files. It does not infer a multi-repository setup or choose assets for you.
- `suggest_snippets`: search active and archived entries equally, including reference-only source and function snippets. Safe-delete and cleanup queries find the bounded Vowen adaptation.
- `get_snippet`: inspect source, dependencies, lifecycle and context requirements.
- `preview_inline`: inspect the repository plan without writing it. Use Vowen CLI to apply a reviewed plan.
- `record_use`: record a completed copy with a stable operation ID. Retrying that ID does not count another use.
- `usage_stats`: inspect local suggestions, inspections, previews and confirmed copies separately.
- `review_lifecycle`: recommend restoring an archive after repeated confirmed use, or reviewing an active entry after observed inactivity. Default thresholds are two copies and 180 days. Pins and active dependents prevent archive recommendations.
- `set_status`: explicitly set active, archived or removed in the local MCP view. Source is retained and a later status change restores discovery. This does not rewrite the catalog checkout or CLI defaults.

Missing history means unknown use. Suggestions are not copies. Repeated copies do not establish correctness: readiness and known defects remain visible during restoration review. Recommendations never move or delete source automatically.

The server supports initialization, capability negotiation, notifications, ping, tool listing and calls, bounded newline-delimited messages, and structured tool errors. Tests exercise a real subprocess handshake and tool calls as well as state permissions, archive discovery, retry deduplication and a read-only inline preview. No agent client's global configuration has been changed automatically.
