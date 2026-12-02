# @vowen/claude-security-plugin

Claude Code plugin bundling Vowen snapshot hooks and the Vowen MCP server.

## Contents

- `.claude-plugin/plugin.json`: Plugin manifest referencing the bundled hooks and MCP server configuration.
- `hooks/hooks.json`: Wires `PreToolUse`, `PostToolUse`, `SessionStart`, `Stop`, and `UserPromptSubmit` to `vowen-hook-snapshot`.
- `.mcp.json`: Registers the `vowen` MCP server using `vowen-mcp`.

## Requirements

Ensure `vowen-hook-snapshot` and `vowen-mcp` are available on `PATH` in the Claude Code environment.
