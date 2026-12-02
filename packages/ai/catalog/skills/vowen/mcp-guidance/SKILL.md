---
name: mcp-guidance
description: Build and verify MCP servers and clients using the official MCP SDK, conformance suite, and extensions (skills, events, auth).
model: claude-haiku-4-5
effort: low
metadata:
  internal: 'false'
  mcp-expose: 'true'
---

# MCP Guidance

Use this when building, extending, or reviewing an MCP server or client in a repo adopting Vowen.

1. Use the official MCP TypeScript SDK (`@modelcontextprotocol/server`, `@modelcontextprotocol/client`, `@modelcontextprotocol/core`) rather than hand-rolling JSON-RPC framing or capability negotiation where the SDK supports it.
2. Read [mcp-extensions-checklist.md](references/mcp-extensions-checklist.md) and adopt the relevant official [MCP Extensions](https://modelcontextprotocol.io/extensions/overview):
   - Skills (`io.modelcontextprotocol/skills`)
   - Events (`io.modelcontextprotocol/events`)
   - Authorization (`io.modelcontextprotocol/ext-auth`)
3. Verify both servers and clients against the official conformance suite (`@modelcontextprotocol/conformance`):
   - List scenarios: `npx @modelcontextprotocol/conformance list --server` and `npx @modelcontextprotocol/conformance list --client`
   - Run server/client scenarios against your built entrypoint before shipping.
4. Run `@modelcontextprotocol/conformance` in CI for any repo shipping an MCP server or client.

## Reference

- [MCP extensions and conformance checklist](references/mcp-extensions-checklist.md)
