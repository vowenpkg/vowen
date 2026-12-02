# memory-codify-nudge

**Type:** PostToolUse hook on Edit/MultiEdit/Write (NUDGE - informational,
never blocks).

## Trigger

Fires when the written `file_path` is a Claude memory-store file:

- `…/.claude/projects/<slug>/memory/<file>.md` - a per-cwd store entry
- `…/memory/MEMORY.md` - a store's index

Silent on every other write.

## What it says

The reminder that lands in the same turn as the save: a memory steers ONE
agent on ONE machine, a guard steers them all. When the memory encodes a rule,
correction, or convention, ALSO codify it as an enforceable artifact - a hook
guard/nudge, a `vowen/*` lint rule, a `.vowen/scripts/check/*` check, or a
`docs/{vowen,repo}/agents.md` rule - then stamp the memory with an `enforcement:` line. It
points at `/codifying-disciplines` and `.vowen/scripts/codify-rule.mts` for the
mechanics. Reference/user memories need no enforcer.

## Division of labor

- **This hook** is immediate and unconditional on a memory write - the
  cheapest moment to codify, while the context is loaded.
- **`uncodified-lesson-nudge`** (Stop) is shape-gated: it re-raises at turn end
  when the written lesson is enforceable AND cites no enforcer, escalating
  across sessions via the learning ledger.
- **`.vowen/scripts/check/memories-are-codified-at-commit.mts`** audits the whole store.

Detail: [`memory-codification`](../../../../../template/base/universal/docs/vowen/agents.md/memory-codification.md)

## Bypass

None - it only prints informational text and cannot block or mutate anything.
