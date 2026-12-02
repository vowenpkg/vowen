# no-commit-ai-attribution-guard

**Type:** PreToolUse hook (GUARD - blocks). Global wiring with vowen roster mode.

## What it does

Blocks a `git commit` tool call whose command text carries AI-attribution
boilerplate ("Assisted-by: Claude Code:…", "Co-Authored-By: Claude",
"🤖 Generated with …") before the commit exists. Vowen repos already strip
attribution at the commit-msg git-hook stage and block it at pre-push. This
guard runs through the user-global dispatcher but activates only when the
command target resolves to a vowen roster member. Non-vowen repositories retain
their own commit policy. An unknown target fails closed as vowen-governed.

The detector is the SAME `containsAiAttribution` the git hooks and
no-github-ai-attribution-guard use, imported from the gate-free shared
module so the surfaces never diverge on what counts as attribution.

Detection scans the WHOLE flattened command once a `git commit` segment is
present - not just the extracted `-m` value - because commit messages are
routinely passed via `-m "$(cat <<'EOF' … EOF)"` heredocs the arg parser
cannot expand. The tradeoff (a compound that both commits and mentions an
attribution string elsewhere gets blocked) is rare and bypassable.

Skipped silently:

- tool_name !== 'Bash'.
- Command has no `git commit` segment.
- No attribution text anywhere in the command.

Bypass: `Allow ai-attribution bypass` (same phrase as the gh/MCP prose
guard - one surface for the operator).

## Bypass

Bypass slug: `ai-attribution`. The grant phrase is typed by the operator; an agent relaying it never counts as a grant.
