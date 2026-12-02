/**
 * @file Claude Code PreToolUse(Edit|Write) hook — changelog-entry-shape-nudge.
 *   NUDGES (non-blocking, exit 0) when a CHANGELOG.md edit adds an entry bullet
 *   that carries no link into docs/{vowen,repo}/agents.md/<topic>.md. The vowen
 *   rule (CLAUDE.md "Prose authoring"): a CHANGELOG entry is a one-line bullet
 *   stating the user-visible change, with the detail linked to an agents.md doc
 *   — `- <change> ([`topic`](docs/vowen/agents.md/<topic>.md))`. The doc is the
 *   source of truth; the changelog stays a scannable index, same diet pattern
 *   as the CLAUDE.md reference card. A NUDGE, not a guard: short bullets
 *   without a doc yet are common mid-work, so this reminds rather than blocks.
 *   The shape is a preference; prose quality is the separate hard gate
 *   (anti-prose-guard) and impl-detail another. Only the ADDED content
 *   matters: a Write's full content, or an Edit's new_string. We flag a `- `
 *   entry bullet that has no `docs/{vowen,repo}/agents.md/` link and isn't a
 *   sub-bullet / heading / blank. No bypass phrase, it never blocks. Exit 0
 *   always.
 */

import path from 'node:path'

import { normalizePath } from '../_shared/normalize-path.mts'

import { defineHook, editGuard, notify, runHook } from '../_shared/guard.mts'
import { resolveRepoRoot } from '../_shared/repo/root.mts'
import { changelogRequiredAt } from '../../../../../../.vowen/scripts/release/changelog-policy.mts'

const CHANGELOG_RE = /(?:^|\/)CHANGELOG\.md$/
const AGENTS_DOC_LINKS = ['docs/vowen/agents.md/', 'docs/repo/agents.md/']

// A top-level changelog entry bullet: `- ` or `* ` at column 0 (not indented
// sub-bullets, which elaborate a parent entry and need no own link).
export function entryBulletsMissingDocLink(content: string): string[] {
  const out: string[] = []
  const lines = content.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (!/^[-*] +\S/.test(line)) {
      continue
    }
    if (AGENTS_DOC_LINKS.some(link => line.includes(link))) {
      continue
    }
    out.push(line.trim())
  }
  return out
}

export const check = editGuard((filePath, content) => {
  if (content === undefined) {
    return undefined
  }
  if (!CHANGELOG_RE.test(normalizePath(filePath))) {
    return undefined
  }
  if (!changelogRequiredAt(resolveRepoRoot(filePath))) {
    return undefined
  }
  const missing = entryBulletsMissingDocLink(content)
  if (!missing.length) {
    return undefined
  }
  const rel = path.basename(filePath)
  const lines: string[] = []
  lines.push(
    `changelog-entry-shape-nudge: ${missing.length} CHANGELOG entr${missing.length === 1 ? 'y' : 'ies'} in ${rel} link no agents.md doc - shape \`- <change> ([\`topic\`](docs/vowen/agents.md/<topic>.md))\``,
  )
  const shown = Math.min(missing.length, 5)
  for (let i = 0; i < shown; i += 1) {
    lines.push(`   • ${missing[i]}`)
  }
  return notify(lines.join('\n'))
})

export const hook = defineHook({
  check,
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  scope: 'convention',
  type: 'nudge',
})

void runHook(hook, import.meta.url)
