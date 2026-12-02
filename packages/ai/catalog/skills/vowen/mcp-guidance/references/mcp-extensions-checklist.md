# MCP Extensions and Conformance Checklist

## Official SDK

- Use `@modelcontextprotocol/server`, `@modelcontextprotocol/client`, and `@modelcontextprotocol/core`.
- Use `@modelcontextprotocol/server/ext/skills` for Skills extension types and helpers.
- Keep `stdio` stdout reserved strictly for protocol messages; write logs and errors to `stderr`.

## Official Conformance (`@modelcontextprotocol/conformance`)

- List available scenarios:
  - `npx @modelcontextprotocol/conformance list --server`
  - `npx @modelcontextprotocol/conformance list --client`
- Run server conformance against your MCP server endpoint or command.
- Run client conformance with `npx @modelcontextprotocol/conformance client --command "<cmd>" --scenario <name>`.
- Gate CI on conformance for repos shipping MCP servers or clients.

## Skills (`io.modelcontextprotocol/skills`)

- Advertise `resources: {}` and `extensions: { "io.modelcontextprotocol/skills": {} }`.
- Implement `skills/list`, `skills/get`, and `resources/read` over `skill://` URIs.
- Require explicit opt-in frontmatter (`internal: "false"`, `mcp-expose: "true"`).
- Reject symlinks, special files, and `realpath` escapes; verify SHA-256 digests and byte sizes.

## Events (`io.modelcontextprotocol/events`)

- Advertise `extensions: { "io.modelcontextprotocol/events": { deliveryModes: [...] } }`.
- Implement `events/list` (with `inputSchema`, `payloadSchema`, and `deliveryModes`) and at least `events/poll` for stateless/`stdio` servers.
- Return opaque `cursor` tokens, `eventId` for client-side deduplication, and `nextPollMs` backoff hints; treat `cursor: null` as "start from now".
- For remote HTTP servers, add `events/stream` (push) or `events/subscribe` (Standard Webhooks HMAC) as needed.

## Authorization (`io.modelcontextprotocol/ext-auth`)

- Local `stdio` servers do not require auth.
- Remote HTTP MCP servers should implement:
  - OAuth Client Credentials for machine-to-machine and CI workflows.
  - Enterprise-Managed Authorization for corporate IdP/SSO and tenant isolation.
  - RFC 8707 resource indicators and RFC 9207 authorization server issuer validation.
