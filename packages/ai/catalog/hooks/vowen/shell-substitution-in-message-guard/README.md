# shell-substitution-in-message-guard

`$(...)` and `` `...` `` in a quoted commit message body, PR comment, or
issue body expand on the user's machine, not the reader's. The substitution
runs before the text is ever seen. This guard blocks command substitution
syntax in surfaces the operator quotes verbatim.

## How it works

The hook scans the message field of a `git commit` call, a `gh pr create`
body, or a `gh issue create` body for shell substitution tokens. It blocks
the call with a one-line explanation when a substitution is found.

## Configuration

No configuration.

## When it fires

- **Event:** PreToolUse
- **Surface:** every repo
