# @vowen/mcp

MCP server presets and integration metadata for Vowen.

## Exports

- `@vowen/mcp` — domain index
- `@vowen/mcp/presets` — `mcp/recommended`

## Guidance for Adopting Repos

- **Official SDK**: Build servers and clients with `@modelcontextprotocol/server`, `@modelcontextprotocol/client`, and `@modelcontextprotocol/core`.
- **Official Conformance**: Verify servers and clients in CI using `@modelcontextprotocol/conformance` (`npx @modelcontextprotocol/conformance list --server` / `list --client`).
- **Catalog Skill**: See `packages/ai/catalog/skills/vowen/mcp-guidance/SKILL.md` for the full checklist.

## MCP Extensions

Vowen follows the [MCP Extensions](https://modelcontextprotocol.io/extensions/overview) framework:

- **Skills (`io.modelcontextprotocol/skills`)**: Built into `vowen-mcp` (`skills/list`, `skills/get`, `resources/read` over `skill://`). Catalog skills opt in explicitly via `SKILL.md` frontmatter (`internal: "false"`, `mcp-expose: "true"`).
- **Events (`io.modelcontextprotocol/events`)**: Built into `vowen-mcp` in **poll** mode (`events/list`, `events/poll`) for `snippet_usage` events, with opaque `cursor` resumption and `eventId` deduplication. Remote HTTP MCP servers adopting Vowen can also add `events/stream` (push) or `events/subscribe` (webhooks).
- **Authorization (`io.modelcontextprotocol/ext-auth`)**: `vowen-mcp` runs over local `stdio` and does not require authentication. Repos adopting Vowen for remote HTTP MCP servers should use OAuth Client Credentials for CI/machine-to-machine flows, Enterprise-Managed Authorization for corporate IdP/SSO, RFC 8707 resource indicators, and RFC 9207 issuer validation.
