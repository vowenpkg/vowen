# no-pr-review-verdict-guard

PreToolUse (Bash) guard. Blocks a `gh pr review` that renders a **verdict** -
`--approve` / `-a` or `--request-changes` / `-r`.

## Why

Formal verdicts require user authorization and the protected `pnpm gh` wrapper.
When approval or changes are requested, submit the corresponding GitHub review
state. A plain comment is not a formal verdict. See
`docs/vowen/agents.md/pr-review-comments.md`.

## What passes

- `pnpm gh pr review --approve` or `--request-changes`, when user-authorized.

- `gh pr review --comment` / `-c` (a comment-only review).
- `gh pr comment` - a plain PR comment.
- Any command without a `gh pr review` verdict flag.

The command is parsed with the vowen shell tokenizer (`_shared/shell-command.mts`),
so a quoted `--approve` inside a comment body or a sibling command cannot
false-fire - the flag only counts when it rides `gh pr review`'s own args.

## Bypass

A person authorizing the verdict types, in a recent message:

```
Allow pr-review-verdict bypass
```
