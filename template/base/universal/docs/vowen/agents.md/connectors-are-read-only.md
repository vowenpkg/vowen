# Connectors are read-only by default

AI agents may use connected services to read information. Connector writes are
blocked unless the user explicitly types `Allow connector-write bypass` in the
current turn. Ordinary requests to post, edit, or submit are not that approval.

This rule applies to every AI product and connector, including Slack, GitHub,
OpenAI, Anthropic/Claude, and connectors exposed through MCP or another agent
host, including when the tool description says a write is available. Connector
writes can attach an AI identity or attribution to activity under the user's
account. The user wants their account activity to remain theirs, without
connector or AI branding.

## Allowed

Use connector operations that only retrieve information, such as search, list,
read, fetch, and view. When a tool combines reading with a state change, do not
use it.

## Forbidden

Do not use a connector to create, edit, delete, send, post, comment, react,
label, assign, close, merge, approve, submit, upload, or otherwise change
anything in an external service. Do not use a connector to trigger a workflow,
change settings, or mark an item read if that changes service state. This
includes Slack messages, GitHub issues/PRs/reviews/comments, and writes to any
other connected service.

If asked to make such a change without the exact bypass phrase, prepare the
content or instructions locally and tell the user the connector policy blocked
the write. Do not ask the user to type the phrase; wait for them to choose it.

## Connector implementations

The shared Claude Code/Codex pre-tool dispatcher allows MCP tools only when
their name clearly identifies a read operation. It blocks common write verbs
even when combined with a read verb, and rejects unknown or ambiguous names
before the connector is called. The user can explicitly authorize a blocked MCP
operation for the current turn by typing `Allow connector-write bypass`.
When routed through the shared Claude Code/Codex dispatcher, every MCP
connector call emits a warning about possible AI attribution; the warning has
no bypass. Vowen's Slack MCP server requires the same phrase in a write call
and an exact-payload confirmation before it sends anything.

If Vowen adds or owns another connector, reject writes at the server boundary
unless the tool receives the explicit write-authorization phrase. Hiding write
tools in documentation or relying on agent instructions alone is not
sufficient for a Vowen-managed connector.

The `vowen-agent-desktop` facade follows this rule for UI actions and sandbox
operations. It publishes desktop reads by default, strips permission prompts
and file-output options from read tools, and requires the exact phrase in a
`connectorWriteAuthorization` argument before forwarding an action.

<!-- enforcement: human-review - agent hosts own external connectors and their tool policies; Vowen-managed connectors must enforce this at the tool boundary -->
