# no-github-ai-attribution-guard

PreToolUse hook that blocks AI-attribution boilerplate on vowen GitHub surfaces and external trackers or chat.

## Why

Vowen PR and issue prose follows the same attribution rule as vowen commits.
Non-vowen PR and issue targets follow their repository policy. Unknown targets,
GitHub releases, discussions, gists, Linear, and Slack remain enforced.

## How

On a `Bash` tool call the guard:

1. AST-parses the command with the vowen `shell-command` parser (`commandsFor(command, 'gh')`) - sees through quoting, `&&`/`|`/`;` chains, and `$(…)`; no command-line regex (per `no-hook-cmd-regex-guard`).
2. For each `gh` invocation whose first non-flag arg is a prose subcommand (`pr`, `issue`, `release`, `api`, `gist`, `discussion`), extracts the prose flag values - `--body` / `--body-text` / `--notes` / `--title` (+ `-b` / `-t`, and the `--flag=value` form) and the `gh api` `body=` / `title=` field (`-f` / `-F` / `--field` / `--raw-field`).
3. Resolves each PR or issue target from `--repo`, REST, GraphQL, or the checkout origin. A confidently non-vowen target defers.

On an `mcp__*` tool call the guard extracts every string field of the tool input. The input shape varies per MCP server, so it scans all string values rather than pinning field names. A body under any key is still a prose surface.

Either way it then:

4. Runs the shared `containsAiAttribution` over the extracted text.
5. If attribution is found and no bypass applies, exits 2 with the fix.

`--body-file` / `--notes-file` (file paths) are out of scope: only args-as-text are inspected. Commit messages are out of scope - the git hooks own them.

## Bypass

User types **`Allow ai-attribution bypass`** verbatim in a recent message (within the last 8 user turns).

## Related

- `.claude/hooks/vowen/_shared/ai-attribution.mts` - the vowen-canonical detector (`containsAiAttribution`, `hasAiAttribution`, `stripAiAttribution`, `AI_ATTRIBUTION_PATTERNS`, `AI_ATTRIBUTION_RE`).
- `.git-hooks/vowen/commit-msg` + `pre-push` - the commit-message side of the same rule.
- `.claude/hooks/vowen/no-ext-issue-ref-guard/` - sibling Bash guard over the same gh prose surfaces (structural template).
