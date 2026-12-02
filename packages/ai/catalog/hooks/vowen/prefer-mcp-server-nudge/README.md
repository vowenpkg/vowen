# prefer-mcp-server-nudge

**Type:** PreToolUse hook (NUDGE - informational, never blocks).

## What it does

The hook recommends configured vowen MCP servers when a shell command or URL
uses the underlying service directly. It also routes file searches to FFF and
browser diagnostics to Chrome DevTools.

<details><summary><b>Rationale, route selection, and skipped patterns</b></summary>

Reaching a server the hard way costs three things the structured tools do not:

- The page behind the URL is rendered HTML behind a login, so a fetch gets
  a sign-in wall or a JS shell rather than the record.
- Fields arrive as prose to re-parse instead of typed values, so an issue
  state or a screen's palette has to be read back out of markup.
- Writes have no path at all. A fetch can read a page; only the tools can
  save a comment, move a status, or create a ticket.

The vowen MCP recommendation registry owns server names, tool prefixes, task
terms, and guidance. The Vowen MCP `recommend_mcp` tool and this hook consume
the same registry.

For route selection, call Vowen MCP `recommend_mcp` first. Treat listed MCP
servers as candidates only: `.mcp.json` declarations do not establish an active
connection. Use only exposed tools and follow the result's exact evidence. If
the result is ambiguous or leaves a target, workflow input, ref, or repository
unresolved, ask for that detail before proceeding. The tool is read-only and
never dispatches workflows or runs package scripts.

The hook writes a short stderr reminder. It never blocks.

Scope: Bash and WebFetch. The hook detects configured service URLs, registered
CLIs, owned stores, and `rg`/`grep`/`find` at a pipeline head. Skipped:

- a URL inside a `git commit -m` / `gh --body` prose value - a mention of a
  ticket, not a reach for it;
- a bare host carrying neither a scheme nor a path (`linear.app` written in
  a sentence or handed to a search as a pattern);
- a host that merely starts with a target host (`notionfake.com`).
- a search downstream from a pipe;
- a `find` operation that uses `-delete` or `-exec`.

</details>

## Bypass

None - it only prints informational text and cannot block or mutate anything.
