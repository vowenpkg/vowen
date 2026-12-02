# claude-md-rule-add-guard

PreToolUse(Edit|Write|MultiEdit) hook that keeps a hand-added `CLAUDE.md`
**rule** in the terse-index shape: CLAUDE.md is a list of one-liners that point
to `docs/{vowen,repo}/agents.md/<topic>.md`, where the detail lives. A new rule
must link its detail doc; the meat belongs in the doc, not inline.

## Fires when

An Edit/Write to a `CLAUDE.md` adds a rule surface - a new `### ` (or `#### `)
section, OR a marked `- ` bullet (carries 🚨 / `.claude/hooks/` / `vowen/<rule>`
/ `.vowen/scripts/check/`) - whose added text does **not** link a
`docs/{vowen,repo}/agents.md/<topic>.md` doc.

## Does NOT fire

- A new section, or a marked bullet, that **does** link a detail doc (the
  canonical shape). A whole section pasted with its `Detail:` link passes; a
  lone marked bullet must carry the link itself.
- **Plain** (unmarked) `- ` bullets - prose list items, not rules. Runaway
  section size is capped by `claude-md-section-size-guard`.
- Rewording an existing line (no new rule surface).
- Edits to non-`CLAUDE.md` files.
- The sanctioned writers: `VOWEN_SYNC=1` - the sync copies CLAUDE.md verbatim -
  and `VOWEN_CODIFY_RULE=1`, the codify-rule agent's own write.

## How to land a new rule

Write it terse and link its doc - vowen-block rules link
`docs/vowen/agents.md/<topic>.md`, per-repo rules (the `🏗️ …-Specific`
postamble) link `docs/repo/agents.md/<topic>.md` - then put the detail in that
doc. Or let `codify-rule.mts` author both from a recorded memory:

```
node .vowen/scripts/codify-rule.mts --memory <path> --apply
```

## Bypass

`Allow claude-md-rule-add bypass` (verbatim, recent user turn) - for the rare
self-contained section that genuinely needs no detail doc. Fails open on a
malformed payload.
