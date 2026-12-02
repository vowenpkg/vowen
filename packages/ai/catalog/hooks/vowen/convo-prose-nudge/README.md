# convo-prose-nudge

**Type:** PreToolUse hook (NUDGE - informational, never blocks).

## What it does

This hook checks PR and issue bodies before Claude posts them with `gh`.
It reads inline bodies and body files.

The hook reports throat-clearing openers, closing filler, demanding request
framing, honesty framing, and other unclear prose patterns. It does not report
the demanding phrase inside code or a short quotation.

A report is a reminder on stderr. It exits with code 0 and does not block.
Use the prose skill and `references/conversational.md` to rewrite the body.

The dispatcher selects Bash commands that contain `gh pr` or `gh issue`.
The vowen parser detects `gh` commands. A parse failure exits silently.

## Bypass

None - it only prints informational text and cannot block or mutate anything.
