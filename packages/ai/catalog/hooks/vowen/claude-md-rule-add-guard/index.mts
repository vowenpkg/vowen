/*
 * @file Claude Code PreToolUse hook — claude-md-rule-add-guard.
 *
 * CLAUDE.md is a terse INDEX: every rule is a one-liner that points to
 * docs/{vowen,repo}/agents.md/<topic>.md, where the detail lives. This guard
 * keeps a HAND-ADDED rule in that shape so the index can't accrete inline
 * prose — the meat belongs in the linked doc, not here.
 *
 * Fires ONLY when an Edit/Write to a `CLAUDE.md` adds a rule surface —
 *   - a new `### `/`#### ` section, OR
 *   - a marked `- ` bullet (carries 🚨 / `.claude/hooks/` / `vowen/<rule>` /
 *     `.vowen/scripts/check/`) —
 * whose added text does NOT link a `docs/{vowen,repo}/agents.md/` topic doc.
 * A rule whose text carries the doc link is the canonical shape and is allowed
 * (a whole section pasted with its `Detail:` link passes; a lone marked bullet
 * must carry the link itself). PLAIN bullets and prose rewording add no rule
 * surface and are always allowed; runaway section size is capped separately by
 * claude-md-section-size-guard. Applies to the vowen block AND the per-repo
 * postamble (vowen rules link `docs/vowen/agents.md/...`, per-repo rules link
 * `docs/repo/agents.md/...`).
 *
 * Does NOT fire on rewording, on plain bullets, on non-CLAUDE.md files, or on
 * the sanctioned writers:
 *   - VOWEN_SYNC=1 (the sync copies the canonical CLAUDE.md verbatim).
 *   - VOWEN_CODIFY_RULE=1 (the codify-rule.mts agent's own write).
 *
 * Exit 2 = block: add a docs/{vowen,repo}/agents.md/<topic>.md link (and move
 * the detail into that doc) or run codify-rule.mts to author both. Bypass:
 * for the rare self-contained rule that genuinely needs no doc.
 *
 * Fails open on parse / payload errors, a guard bug must not block edits.
 */

import { readFileSync } from 'node:fs'
import process from 'node:process'

import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { resolveEditedText } from '../_shared/payload.mts'
import { verdictLine } from '../_shared/verdict.mts'
import { normalizePath } from '../_shared/normalize-path.mts'

const DOC_LINK_RE = /docs\/(?:vowen|repo)\/agents\.md\//

// True when the edited path is a CLAUDE.md, the repo-root or template copy.
export function isClaudeMd(filePath: string): boolean {
  return /(?:^|\/)CLAUDE\.md$/.test(normalizePath(filePath))
}

// True when a `- ` bullet carries a hard-rule marker / enforcer citation — a
// rule list-item, which, like a section, must point to a detail doc. A plain
// bullet with none of these markers is prose, not a rule.
function isMarkedBullet(line: string): boolean {
  if (!/^\s*-\s/.test(line)) {
    return false
  }
  return (
    line.includes('🚨') ||
    line.includes('.claude/hooks/') ||
    /\bsocket\/[a-z-]+/.test(line) ||
    line.includes('.vowen/scripts/check/')
  )
}

// True when the new content adds a rule surface — a `### `/`#### ` section OR a
// marked `- ` bullet — but does NOT link a docs/{vowen,repo}/agents.md/<topic>.md
// detail doc anywhere in the added text. That undeferred rule is the one shape
// this guard blocks. A rule whose added text carries the doc link is the
// canonical terse-index shape (allowed); plain bullets and prose rewording add
// no rule surface and are allowed too.
export function addsUndeferredRule(content: string): boolean {
  const lines = content.split(/\r?\n/)
  let hasRuleSurface = false
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (/^#{3,4}\s+\S/.test(line) || isMarkedBullet(line)) {
      hasRuleSurface = true
      break
    }
  }
  if (!hasRuleSurface) {
    return false
  }
  return !DOC_LINK_RE.test(content)
}

// The lines the edit ADDS or REWRITES, taken from the full post-edit document.
// A partial-line Edit's `new_string` can be a fragment whose doc link lives in
// the untouched tail of the same line — judging the fragment false-positives on
// a reword. Judging full resulting lines can't. `undefined` before (a new file)
// means every line is added.
export function resultingChangedLines(
  before: string | undefined,
  after: string,
): string {
  if (before === undefined) {
    return after
  }
  const beforeLines = new Set(before.split(/\r?\n/))
  return after
    .split(/\r?\n/)
    .filter(line => !beforeLines.has(line))
    .join('\n')
}

export const check = editGuard((filePath, content, payload) => {
  if (!isClaudeMd(filePath) || !content) {
    return undefined
  }
  // Sanctioned writers: the sync, verbatim copy + the codify script's
  // own agent write. Both legitimately add rules.
  if (
    process.env['VOWEN_SYNC'] === '1' ||
    process.env['VOWEN_CODIFY_RULE'] === '1'
  ) {
    return undefined
  }
  // Judge the FULL resulting changed lines, not the raw new_string fragment.
  // Fall back to the fragment when the post-edit text can't be resolved (the
  // edit wouldn't apply anyway — the tool call itself is about to error).
  const after = resolveEditedText(payload)
  let scanText = content
  if (after !== undefined) {
    let before: string | undefined
    try {
      before = readFileSync(filePath, 'utf8')
    } catch {}
    scanText = resultingChangedLines(before, after)
  }
  if (!addsUndeferredRule(scanText)) {
    return undefined
  }
  return block(
    [
      verdictLine(
        'block',
        'claude-md-rule-add-guard',
        'a new CLAUDE.md rule (### section or marked bullet) needs a detail-doc link.',
      ),
      `File: ${filePath}`,
      'fix: link docs/{vowen,repo}/agents.md/<topic>.md and move the detail there, or run `node .vowen/scripts/codify-rule.mts --memory <path> --apply`.',
      '',
    ].join('\n'),
  )
})

export const hook = defineHook({
  bypass: ['claude-md-rule-add'],
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  scope: 'convention',
  type: 'guard',
})

void runHook(hook, import.meta.url)
