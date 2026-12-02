---
name: prose
description: Edit human-facing prose to remove AI patterns, padding, hedging, and awkward generated phrasing.
user-invocable: true
allowed-tools: Read, Edit, Write, Grep
model: claude-sonnet-5
effort: medium
context: fork
metadata:
  internal: true
---

# prose

Edit human-facing prose without changing its meaning.

Adapted from Hardik Pandya's MIT-licensed `stop-slop`: https://github.com/hardikpandya/stop-slop.
Edit canonical files in `vowen/template/`. The sync updates downstream copies.

## Procedure

1. Read `docs/vowen/agents.md/prose-style-and-doctrine.md` for surface routing, exceptions, and writing policy.
2. Read `docs/vowen/agents.md/reporting-in-ste100.md`. Follow STE when guidance conflicts.
3. Identify the intended reader, claim, and evidence. Preserve technical precision and the doctrine's protected content.
4. Remove unnecessary text. Use [phrases](references/phrases.md) and [structures](references/structures.md) to diagnose problems, not to override policy.
5. For conversational surfaces, use [the editing examples](references/conversational.md). Follow the doctrine's surface formatting requirements.
6. Compare the draft with the original. Correct any changed meaning, missing evidence, or unsupported claim.
7. Run the applicable repository prose checks. Stop when the draft is clear, accurate, and compliant.

When you reproduce hook or terminal output, put the exact output in a `text`
block. Keep explanations outside the block. Do not render Markdown inside the
output.

[Additional examples](references/examples.md) illustrate editing choices. Examples do not replace the doctrine or STE.
