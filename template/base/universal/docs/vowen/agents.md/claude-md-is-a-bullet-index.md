# CLAUDE.md is a bullet index

`CLAUDE.md` is a flat, scannable index of rules. **Every rule is its own `-`
bullet - never a prose paragraph.** This holds in the vowen block AND the
repo-specific (🏗️) section.

## The rule

- **One rule, one bullet.** Write `- <rule, one line>. (\`hook/path\`)
  [\`topic\`](docs/<tier>/agents.md/<topic>.md)`. Not a flowing sentence or
  paragraph.
- A `###` section may open with **at most one** short orienting sentence;
  everything actionable beneath it is bullets.
- **Detail lives in docs, not here.** The bullet states the rule in one line
  and links out; never inline the explanation, case list, or rationale.
- Adjacent guards: `claude-md-size-guard` (40 KB cap),
  `claude-md-section-size-guard` (≤8 lines/section),
  `claude-md-defer-detail-nudge`, `claude-md-rule-add-guard` (new section /
  marked bullet must link a doc).

## Why

A bullet list is greppable and scans in seconds; a paragraph buries the rule
inside sentences. The index says _what_ in one line and points to _where_ -
depth belongs in the topic doc.
