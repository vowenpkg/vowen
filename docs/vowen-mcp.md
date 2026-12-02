# Vowen MCP

The local server follows the [MCP stdio transport](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports). Start it with `node /absolute/path/to/vowen/dist/bin/vowen-mcp.mts`. Standard output holds protocol messages; errors and logs go to standard error. Skills support uses the official MCP TypeScript SDK and needs no network service.

The stdio server starts a per-user daemon on demand. That daemon shares its catalog cache and usage state with the CLI. It stays up until you stop it with `node /absolute/path/to/vowen/dist/bin/vowen.mts daemon stop`. Run `daemon status` or `daemon start` to check or start it. IPC uses a private local socket on POSIX and a local named pipe on Windows. Vowen stores no credentials. FNOX stays the intended credential store, and no FNOX adapter is active yet.

The CLI, MCP server, and standalone `vowen-daemon` binary share one storage root. `--home` wins first, then `VOWEN_HOME`, then `~/.vowen`. MCP and CLI tools connect to the running daemon. Starting a running daemon is safe and prints its status. `daemon status` never starts a process. The standalone daemon stays in the foreground and stops on a local `daemon stop` call. POSIX state folders use mode 0700 and the socket uses mode 0600. Vowen rejects unexpected files, symlinks, or sockets owned by another user instead of replacing them.

Add this entry to your agent client's MCP config, with your real path:

```json
{
  "mcpServers": {
    "vowen": {
      "command": "node",
      "args": ["/absolute/path/to/vowen/dist/bin/vowen-mcp.mts"]
    }
  }
}
```

Pass `--home /private/path` or set `VOWEN_HOME` to pick storage. The default path is `~/.vowen/state/mcp/`. Folders are private, and event files use mode 0600 on POSIX. Atomic event writes keep agents from overwriting each other's counts. Vowen drops prompts, repo paths, source code, credentials, and raw operation IDs.

This storage holds only search and usage data. Every inline run writes project-owned files. Those files have no runtime link to the MCP server, its state folder, or the Vowen checkout. Projects do not form a synced group.

The tools are:

- `discover_assets`: list context settings and catalog skills, rules, agents, commands, agent guides, and hook source. Output shows scope, read-only state, install state, and run readiness. Filter by `kind` or `profile`.
- `inspect_asset`: read a found source and its support file paths without writing to a project. Internal asset deps and external source paths appear in separate lists. Hook sources stay marked `withheld-unbundled`, turned off, and not ready to run or install. Reading an asset does not mean its deps are bundled or reviewed.
- `discover_contexts`: scan for npm, Rust, Go, and C++ package files, workspace roots, and nested repos. It writes no config or files. It does not guess a multi-repo layout or pick assets for you.
- `suggest_snippets`: search active and archived items together, including reference source and function snippets. Safe-delete and cleanup searches find the bounded Vowen version.
- `get_snippet`: view source, deps, lifecycle, and context rules.
- `preview_inline`: check the repo plan without writing files. Run the Vowen CLI to apply a reviewed plan.
- `record_use`: log a finished copy with a stable operation ID. Retrying that ID does not log a second use.
- `usage_stats`: view local suggestions, reads, previews, and confirmed copies separately.
- `review_lifecycle`: suggest restoring an archive after repeated real use, or reviewing an active item after idle time. Default limits are two copies and 180 days. Pins and active dependents block archive advice.
- `set_status`: set active, archived, or removed in your local MCP view. Source stays intact, and a later status change restores search. This does not change the catalog checkout or CLI defaults.
- `lookup_package_metadata`: look up keyless package metadata and OpenSSF Scorecard data from `api.deps.dev`. Output includes versions, licenses, publish dates, deprecation status, OSV advisory IDs, dependency graphs, and Scorecard checks with rate limiting and local disk caching. Use Socket for malware checks.

Missing logs mean unknown use. Suggestions do not count as copies. Repeated copies do not prove code is sound; readiness and known bugs stay visible during review. Agent assets are source-only, and Vowen never auto-applies files. Advice never moves or deletes source on its own.

The server supports startup, feature checks, notices, ping, tool lists and calls, bounded newline-split messages, and structured tool errors. Tests run a real subprocess handshake and tool calls. They also check state file modes, archive search, retry dedupe, and a read-only inline preview. No agent client's global config changes on its own.

## Skills extension

The server lists the MCP Skills extension for clients that ask for it. Only `mcp-guidance` and `writing-disclosures` are public today. Their frontmatter has an explicit `metadata.mcp-expose: "true"` opt-in. `gh-stack`, `setting-up-private-github-apps`, and `using-jev` stay internal because they need Vowen workflows, private-preview features, or Vowen-only tools. Other Vowen MCPs do not serve a skill catalog. The agent-desktop facade forwards Skills only when its upstream lists the extension. It then allows reads only for skill and file URIs in that upstream manifest. Separate `desktop_skills_*` tools do not count as this extension.

`skills/list` and `skills/get` return the skill entry and its full file list, with SHA-256 hashes and byte sizes. `resources/read` serves only URIs from that list. Skills are read on demand and never run. The MCP link does not grant their listed tools or rights. A host must apply its own approval and origin rules before loading skill text. The server locks the manifest and file bytes while it runs; restart it to serve catalog edits. The SDK client test checks the manifest and file hash through the official Skills client.

## Events extension

The server advertises `io.modelcontextprotocol/events` with `deliveryModes: ["poll"]`. `events/list` returns the `snippet_usage` event definition (`inputSchema`, `payloadSchema`, and `deliveryModes`). `events/poll` reads recorded usage and lifecycle events from local state, returning opaque `cursor` tokens for resumption, `eventId` values for deduplication, and `nextPollMs` backoff hints (`cursor: null` starts from now).

## Adopting MCP in other repos

Repos adopting Vowen for MCP servers or clients should use the official MCP TypeScript SDK (`@modelcontextprotocol/server`, `@modelcontextprotocol/client`, `@modelcontextprotocol/core`), verify compliance with the official conformance suite (`@modelcontextprotocol/conformance`), and follow the `mcp-guidance` skill for Skills, Events, and Authorization (`io.modelcontextprotocol/ext-auth`) extensions.
