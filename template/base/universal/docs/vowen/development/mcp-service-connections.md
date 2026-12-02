# MCP service connections

Run `pnpm mcp` to authenticate registered providers through the active harness.
The command opens browser authentication where the provider supports it.
Native clients store and refresh their OAuth credentials. Linear, Notion, Sanity,
and Refero support `Claude`, `Codex`, and `OpenCode`. ReadMe supports public access in
the vowen default and can use a key in private client settings.

Select one service:

```sh
pnpm mcp notion
pnpm mcp slack
pnpm run mcp:status readme
```

For attended Slack sign-in through Sigil, run `pnpm mcp slack login`.
This opens Sigil in your default browser. Complete sign-in and open the Slack
application for your workspace. Type `ready` at the terminal to start Slack
OAuth, then select the intended workspace during consent. If the browser cannot
open Sigil, the command starts Slack authentication directly. Without an
interactive terminal, it opens Sigil and reports that human sign-in is pending.
After sign-in, `pnpm mcp slack --refresh` starts Slack OAuth without
reopening Sigil. This flow does not configure the local Vowen Slack token binding.
Run `pnpm mcp slack logout` to clear the hosted Slack MCP credential from the
selected native client.

`mcp:status` does not open a browser or change configuration. The command
detects one active client by default. From a terminal, choose a client explicitly:

```sh
pnpm run mcp:status --client codex
pnpm mcp --client opencode vowen-notion
```

Supported clients are `Codex`, `OpenCode`, and `Claude`. Missing or conflicting
client markers stop authentication before any browser action unless `--client`
is supplied. Each login has a three-minute deadline.
Cancellation stops the native command. A noisy command stops when captured output exceeds 64 KiB.
Captured native configuration and error output are not printed.

| Service | Authentication       | Setup                                                               |
| ------- | -------------------- | ------------------------------------------------------------------- |
| Slack   | Registered OAuth     | Complete browser consent in the active native client.               |
| ReadMe  | Public documentation | No credential is required for the vowen default.                    |
| Sanity  | Native OAuth         | Complete browser consent for the required organization and project. |
| Notion  | Native OAuth         | Complete browser consent for the selected workspace.                |

ReadMe's authoring server is `https://docs.readme.com/mcp`.
It differs from a project's public documentation search server.
ReadMe does not document an OAuth login for this server.
The vowen default connects without a key for public documentation.
For project access, configure `Authorization: Bearer ${README_API_KEY}` in private client settings and supply the key through the existing keychain shell bridge.
The connection command opens ReadMe's dashboard when that explicit configuration lacks its key.
Credentials belong in the environment, OS keychain, or native client storage.

`pnpm mcp <provider>` resolves a short name such as `notion` or `slack`
to its configured vowen server. For Slack, `slack` selects `feet-slack`;
use `vowen-slack` only when you need the local server. The command detects the
active client. Slack connects and explicit logins open Sigil and renew native
OAuth. Other providers reuse valid sessions and start native OAuth only when
needed.
Use `pnpm mcp slack --refresh` only after a
Slack tool reports an authentication error. Native clients refresh stored OAuth
credentials automatically; routine tool use does not need `--refresh`.
Use `pnpm run mcp:status feet-slack` for read-only status. Run a read-only
Slack tool in the active client to verify service access. CI checks status and does
not start browser login.

The local `vowen-slack` server uses an existing environment or keychain credential when one is configured.
Without a local credential, `read_thread` and `read_channel` use the saved hosted connection for the active native client through bounded native calls.
These calls do not invoke a model or copy OAuth credentials.
Hosted channel reads accept limits from 1 through 100 and preserve pagination information.

A failed local-token request never switches to hosted authentication.
Search, user lookup, and writes still require a local token.
Hosted authentication does not provision that token or reload an existing local transport.
Reload the local connector after installing updated connector scripts.
Native status does not verify Slack tool access. Run a read-only hosted tool before you report access.
The GitHub PR and Release App identifiers belong in the declared CI secrets.

An explicit `Claude` connection can register an unapproved project server with `claude mcp add --scope local`.
The command checks the selected server's canonical URL and public OAuth metadata before registration.
`Claude` stores this registration privately for the current project. An existing local registration takes precedence and is preserved.
Registration runs once and verifies the resulting local entry before login.
Browser consent still requires your approval. `mcp:status` does not register servers.

The command distinguishes configuration and saved credentials from native connection evidence.
For Codex, `credential-present` means an OAuth credential is stored. It does not prove that a service accepts tool requests.
Run a read-only tool in the selected client to verify service access. If a tool reports an authentication error, rerun `pnpm mcp <vowen-server> --refresh`.
Unrecognized project configuration and denied consent require user action. The command does not repeat login attempts automatically.
For stale local server processes, use `pnpm run mcp:reset --dry-run`, then reset the affected checkout.

Provider contracts: [Slack](https://docs.slack.dev/ai/slack-mcp-server/connect-to-harnesses/), [ReadMe](https://docs.readme.com/main/docs/readmes-mcp-server), [Sanity](https://www.sanity.io/docs/ai/mcp-server). [`Claude` configuration scopes](https://code.claude.com/docs/en/mcp).

## MCP protocol lifecycle

The Vowen MCP server supports both protocol lifecycle eras. Versions through
`2025-11-25` use `initialize`, then `notifications/initialized`, before normal
requests. Version `2026-07-28` is stateless: each request carries the protocol
version in `_meta`, and `server/discover` is an optional capability probe. A
modern request does not change the handshake state used by legacy requests.

## MCP Events

The [MCP Events extension](https://modelcontextprotocol.io/extensions/events/overview)
lets a client list, poll, or stream server events, and optionally register webhook
subscriptions. Vowen's connection commands preserve each server's URL and
credentials in the selected native client; the client owns capability negotiation,
event polling or streaming, cursor storage, and webhook delivery. A configured
connection alone does not enable Events. Both the MCP client and server must
support the extension and protocol revision `2026-07-28` or later.

The agent-desktop policy wrapper forwards Events requests only when the server
advertises `io.modelcontextprotocol/events` through `server/discover`. It passes
event payloads through as untrusted input. Webhook subscription changes require
the current-turn `Allow connector-write bypass` authorization, like other
connector writes.

## Building and testing MCP servers

Repos adopting Vowen should build MCP servers and clients using the official MCP
TypeScript SDK (`@modelcontextprotocol/server`, `@modelcontextprotocol/client`,
`@modelcontextprotocol/core`) and verify every created server or client with the
official conformance suite (`@modelcontextprotocol/conformance`, e.g.
`npx @modelcontextprotocol/conformance list --server` / `list --client` and CI
runs). Follow the `mcp-guidance` skill for `io.modelcontextprotocol/skills`,
`io.modelcontextprotocol/events`, and `io.modelcontextprotocol/ext-auth`.

## 1Password

The `vowen-1password` server uses the official desktop application's local MCP server.
The canonical MCP configuration supplies the same launcher to `Claude`, `Codex`, and `OpenCode`.
Run `pnpm run mcp:1password --json` to check installation without starting authentication.
This check reports executable availability, not account access.

In 1Password, enable Settings > Labs > MCP Server and Settings > Developer > Integrate with MCP clients.
Restart the MCP client, then approve the connection in 1Password.
The application controls sign-in and per-Environment approval; this is not a hosted OAuth connection.

Use this server to list Environment names and variable names or organize Developer Environments.
It does not search ordinary vault items or return stored secret values.
Use `pnpm run setup:ci:local <SECRET_NAME>` for vault search and protected Keychain import.
Keep the vowen's no-`.env` storage policy. Do not use the server's local environment-file mounting tool for vowen credentials.

[1Password MCP setup and authorization](https://www.1password.dev/environments/mcp-server).
