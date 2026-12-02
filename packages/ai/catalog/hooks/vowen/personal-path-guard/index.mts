#!/usr/bin/env node
// Claude Code PreToolUse hook — personal-path-guard.
//
// Edit-time twin of the commit-time `scanPersonalPaths` check
// (.git-hooks/vowen/pre-commit.mts → scanPersonalPaths in
// .git-hooks/_shared/util.mts). The commit-time scanner only fires
// once a leak is already on disk and staged; this hook blocks the
// Write/Edit BEFORE a hardcoded personal path lands, so the model
// fixes it in the same turn instead of discovering it at `git commit`.
//
// Blocks Edit/Write tool calls whose about-to-land content contains a
// real personal path — a hardcoded local USERNAME leak:
//
//   /Users/<user>/...      (macOS)
//   /home/<user>/...       (Linux)
//   C:\Users\<USERNAME>\...    (Windows)
//
// Username-free forms are the OPPOSITE of a leak and are NOT flagged:
// `~/...`, `$HOME/...`, and the canonical placeholders
// `/Users/<user>/`, `/home/<user>/`, `C:\Users\<USERNAME>\`.
//
// Exit codes:
//   0  — allow.
//   2  — block. Stderr carries the operator-facing fix.
//
// Fails OPEN on any internal error (exit 0 + stderr log) so a bad hook
// deploy can't hang the session.

import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'
import { suppressionCoversLine } from '../_shared/markers.mts'
// Personal-path matcher imported from the gate-free cross-tree shared module —
// the SAME regexes + filter + rewrite the commit-time scanPersonalPaths uses,
// so the two surfaces can't drift, was a lock-step inline copy.
import {
  isPurePlaceholder,
  PERSONAL_PATH_RE,
  suggestPlaceholder,
} from '../../../../../../template/base/universal/.git-hooks/_shared/personal-path.mts'

// Only inspect text files where a hardcoded local path is a real leak.
// Lockfiles, vendored, and node_modules trees legitimately carry
// absolute paths and are not author-written source.
const EXEMPT_PATH_PATTERNS: RegExp[] = [
  /(?:^|\/)node_modules\//,
  /(?:^|\/)vendor\//,
  /(?:^|\/)upstream\//,
  /(?:^|\/)external\//,
  /(?:^|\/)third_party\//,
  /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/,
]

export interface PersonalPathHit {
  line: number
  text: string
  suggested: string
}

export function isInScope(filePath: string): boolean {
  if (!filePath) {
    return false
  }
  for (let i = 0, { length } = EXEMPT_PATH_PATTERNS; i < length; i += 1) {
    if (EXEMPT_PATH_PATTERNS[i]!.test(filePath)) {
      return false
    }
  }
  return true
}

export function scanPersonalPaths(content: string): PersonalPathHit[] {
  const hits: PersonalPathHit[] = []
  // CRLF-tolerant split — a trailing \r would break the regex anchors
  // and let a leak slip past on Windows-authored content.
  const lines = content.replace(/\r\n/g, '\n').split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const raw = lines[i]!
    // NFKC-normalize before match — catches full-width / ligature
    // variants of `/Users` that would slip past the ASCII-only regex.
    const line = raw.normalize('NFKC')
    if (!PERSONAL_PATH_RE.test(line)) {
      continue
    }
    if (isPurePlaceholder(line)) {
      continue
    }
    // Per-line opt-out: `// oxlint-disable-next-line vowen/personal-path-placeholders` — the same
    // marker the commit-time scanner honors via skipDocs.
    if (suppressionCoversLine(lines, i, 'personal-path')) {
      continue
    }
    hits.push({
      line: i + 1,
      text: raw.trim(),
      suggested: suggestPlaceholder(raw).trim(),
    })
  }
  return hits
}

export function formatBlockMessage(
  filePath: string,
  hits: PersonalPathHit[],
): string {
  const first = hits[0]!
  const needsFix = Boolean(first.suggested) && first.suggested !== first.text
  const evidence = needsFix
    ? `Line ${first.line}: ${first.text} -> ${first.suggested}`
    : `Line ${first.line}: ${first.text}`
  const more = hits.length > 3 ? ` …and ${hits.length - 3} more` : ''
  const lines = [
    `personal-path-guard: ${hits.length} hardcoded personal path${hits.length === 1 ? '' : 's'} in ${filePath} - a real path leaks the author's username.`,
    `saw: ${evidence}${more}`,
  ]
  if (needsFix) {
    lines.push(
      'fix: use /Users/<user>/... or /home/<user>/... or C:\\Users\\<USERNAME>\\..., or `$HOME`/`~/`.',
    )
  }
  return lines.join('\n')
}

export const hook = defineHook({
  check: editGuard((filePath, content) => {
    if (!isInScope(filePath)) {
      return undefined
    }
    const source = content ?? ''
    if (!source) {
      return undefined
    }
    const hits = scanPersonalPaths(source)
    if (hits.length === 0) {
      return undefined
    }
    return block(formatBlockMessage(filePath, hits))
  }),
  event: 'PreToolUse',
  matcher: ['Edit', 'Write', 'MultiEdit'],
  type: 'guard',
})
void runHook(hook, import.meta.url)
