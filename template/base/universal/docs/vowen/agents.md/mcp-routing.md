# MCP routing

## GitHub read and write routes

Use the current agent's GitHub connector first for reads. "Agent connector" means the connector available to the active harness, such as Codex, Claude, or OpenCode; do not assume another harness has the same tools or access.

Inspect the tool's declared behavior before using it. A successful read of the target repository confirms access for that operation. Tool discovery or login metadata alone does not prove repository access. Use the requested read as the access check instead of adding a separate probe. If the connector is missing, cannot access the target, or cannot return the required evidence, use `pnpm gh` or `pnpm gh api` for the read. Do not repeat credential prompts to keep a connector route alive.

Reads retrieve existing state without changing GitHub: fetch diffs, files, comments, review states, checks, logs, or metadata; list or search resources. A REST GET or a GraphQL query is a read only when it has no side effects. Transport alone is not the distinction: GraphQL queries use HTTP POST too.

GraphQL is not inherently a write. Classify the selected operation: `query` reads, `mutation` writes. An unnamed `{ ... }` operation is query shorthand. The JSON request field named `query` can contain a mutation, and operation names are arbitrary. Do not classify by HTTP method, field name, operation name, or a keyword search. For a tool that accepts arbitrary GraphQL, connector use requires validated query-only behavior or syntax parsing that identifies the selected operation, including `operationName` when needed. Until that capability is verified and supported by the guard, use `pnpm gh api graphql`. See [GitHub's operation definitions](https://docs.github.com/en/graphql/guides/forming-calls-with-graphql#about-query-and-mutation-operations) and [GraphQL operation syntax](https://graphql.org/learn/queries/#operation-type-and-name).

Avoid generic agent-connector `execute` tools for GitHub. Use a classified read tool or the `pnpm gh` route instead.

## MCP feedback and issue drafts

Treat feedback as useful input, not permission to publish. A project may expose a read-only `get_feedback_template` tool that returns its issue fields, public/private reporting routes, and any support boundaries. Do not expose a generic `submit_feedback` or `report_feedback` tool as read-only: if it sends, stores, or forwards a report, it is a write and must follow the connector policy above.

Draft feedback locally. Include the user impact, affected tool/server and version when known, a minimal safe reproduction, and expected versus observed behavior. Label a proposed fix as a hypothesis. Remove credentials, personal data, private URLs, and customer content; do not send sensitive security reports to a public issue route. Search for duplicates with sanitized terms and link an existing issue when appropriate.

Do not forward feedback to Slack, create an issue, or open a PR automatically. Show the exact sanitized report and destination for review. If the user asks to file it, use the repository's documented native CLI or script, not a connector; verify the created issue and return its URL. Maintainers decide whether a report needs code changes.

Writes change state or trigger an action: create, edit, delete, close, reopen, merge, approve, request changes, request reviewers, add reactions, submit suggestions, resolve threads, hide comments, or dispatch workflows. Every GitHub write uses `pnpm gh` or `pnpm gh api`. Do not use agent connectors or browser actions for writes. Treat mixed or unclear operations as writes until their behavior is verified. A dry-run label does not establish read-only behavior.

Never replace an authorized write with a connector write when CLI authentication fails. Repair the supported credential path or report the blocker. Follow [PR review comments](pr-review-comments.md) for formal verdicts, inline suggestions, thread resolution, and comment minimization.

Vowen MCP is the vowen's operations guide. It should make the consistent,
supported path easy to find and help the agent ship the requested work. Be firm
about evidence and safety; be flexible about the method when the standard path
is missing or causes needless friction.

## Choose the supported route

Call Vowen MCP `recommend_mcp` first when selecting a route. Give it the
operation and target repository. Use only tools that are exposed and follow the
returned evidence. A server declaration is a candidate, not proof that the
server is connected. If Vowen has no match, inspect the repository's documented
MCP, script, or workflow entry point. Do not invent tool names, endpoints, or
commands.

When a local Vowen hook blocks an action, use Vowen MCP `hook_bypass` with the
guard name or blocked action to find the exact phrase documented by that hook.
The lookup reports the local README and does not grant authorization.

Before asking for missing information, check the repository instructions,
current task state, available tools, package scripts, and prior decisions in
the conversation. Carry forward explicit authorization and constraints. Ask
once only when a required decision or authorization cannot be established from
that evidence. When the user says to continue, resume the existing checklist
and keep independent work moving. Do not repeatedly ask for credentials or
repeat a blocked attempt; use the documented credential provider and refresh
flow, and never expose secret values or bypass safety controls.

When the user says to remember a preference or corrects a repeated workflow
failure, apply it now and record the durable rule in the narrowest canonical
guidance so future tasks do not require the same correction.

For Vowen API credentials, use Fnox and its documented setup or refresh
flow. Never ask the user to paste the token or fall back to direct 1Password
lookup when Fnox can retrieve it. Use a service MCP for structured Slack,
Notion, Refero, or Linear work when it is connected.

Use `vowen-browser` for read-only work in the user's paired Chrome session via
OpenCode Browse. It does not expose arbitrary page execution or provider writes.
Use `vowen-agent-browser` for public pages, isolated flows, and browser-based
verification. Provider-owned native tasks may use the internal bounded Browse
task API with exact origins and post-action checks; do not expose its click,
fill, or evaluation surface as a general MCP tool.

Use `vowen-agent-desktop` to inspect desktop apps and to work inside an
agent-desktop-managed guest when the task requires it. This does not sandbox
the agent's shell or browser in the same environment. Its read tools are
available by default; UI actions, sandbox lifecycle commands, and guest command
execution require the exact current-turn connector-write phrase. Follow the
[agent-desktop sandbox workflow](../workflows/agent-desktop-sandboxes.md) before
setting up or using a VM. Follow the [safe-execution rules](safe-execution.md)
when choosing isolation for the whole task.

Use the repository's canonical package script when it owns the operation,
including remote release workflows. For an interrupted release, reconcile the
ledger, workflow run, and package registry before retrying or resuming. Report
publication only after the expected version is visible in the registry. Treat
recommendations as routing guidance: they do not execute scripts, dispatch
workflows, or grant authorization.

For an explicitly authorized default-branch landing by a verified repository
admin, use `pnpm run github:admin:push`. Do not fall back to plain `git push` or
open a PR only because a protected-branch rule rejected an ordinary push. For
an existing PR the user asked to land, use
`pnpm run github:admin:merge --pr <number> --expected-source <sha>` after verifying
that the PR is open and non-draft, its head is signed, required checks pass for
that exact head, and the command confirms the base and merge receipt. Do not
describe either route as complete until its remote result is verified.

Prefer reusable `.mts` scripts for recurring or multi-step actions. Search for
an existing script first. When the action should be repeatable, add a
domain-named script, matching package command, and clear `--help` text instead
of leaving a one-off command sequence. Use intuitive, safe defaults for the
common path; reserve flags for meaningful alternatives and overrides. For
every new script, add tests at a path that mirrors the source path. For related
script files, group repeated hyphenated prefixes into domain subdirectories,
and move their imports, tests, package commands, and other references together.
Follow the repository's module-naming guidance.

## Keep work moving

Run long CI monitoring, review follow-ups, and bot-comment follow-ups in a
background task when supported. Keep feature work in the foreground and
continue independent tasks while checks run. Track the job and report useful
changes; do not hold the foreground while polling.

Follow each repository's branch and release policy for writes. A user's admin
role alone does not select a write path; use the explicitly requested action
when repository policy and authorization allow it. Verify the result at its
authoritative destination before calling it complete: check the remote ref
after a push, the PR state after a merge, the CI run after a check, and the
registry after a release. Keep status updates brief and current.

When a hook or policy blocks progress, identify the specific restriction and
assess whether a narrower supported rule would remove needless friction. Fix
the narrow rule when authorized; otherwise report the blocker and keep other
work moving. Never silently disable a safety control.

## ODAI-guided workflow direction

The current router only recommends routes. The future Vowen MCP should also
help agents start approved, repository-owned GitHub workflows through an
ODAI-guided path, using patterns such as
[`instant-factory`](https://github.com/mikolalysenko/instant-factory) as a
reference. It should select from verified workflows, validate required inputs
and repository/ref scope, respect each workflow's approval rules, return the
run identity, and track the result in the background while the agent continues
independent work. Report completion only after checking the finished run and
its outputs. Do not claim this capability until the dispatch and follow-up
tools exist and their workflow catalog is verified.
