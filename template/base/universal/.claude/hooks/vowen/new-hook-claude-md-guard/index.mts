#!/usr/bin/env node
import { sharedTemplateBaseAgentsMdPath } from '../../../../scripts/vowen/paths/util.mts'
// Claude Code PreToolUse hook — new-hook-claude-md-guard.
//
// Blocks Write/Edit operations that create or modify a hook's
// `index.mts` unless the relevant CLAUDE.md contains a backticked
// `(`.claude/hooks/<hook-name>/`)` citation (minimal form — no prose
// wrapper required).
//
// Two-mode behavior:
//
//   1. In keel (path matches `template/base/universal/.claude/hooks/`):
//      checks `template/base/universal/CLAUDE.md` — the keel-canonical source.
//      Forces any new hook to land alongside a documented rule.
//
//   2. In every keel repo (path matches `.claude/hooks/` at repo
//      root): checks the repo's `CLAUDE.md`. Catches downstream
//      forks — if someone adds a hook locally (against the
//      no-keel-fork rule), the missing citation in the cascaded
//      keel block blocks the edit. Defense in depth on top of
//      no-keel-fork-guard.
//
// Fires on:
//   - Write to `<repo>/template/base/universal/.claude/hooks/<name>/index.mts` (keel)
//   - Edit to `<repo>/template/base/universal/.claude/hooks/<name>/index.mts` (keel)
//   - Write/Edit to `<repo>/.claude/hooks/<name>/index.mts`, any keel repo
//
// Skips:
//   - `_shared/`, not a hook, just helpers
//   - Test files (`test/*.test.mts`)
//   - This hook itself (chicken-and-egg)
//
// Bypass: `Allow new-hook bypass` in a recent user turn.

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { block, defineHook, editGuard, runHook } from '../_shared/guard.mts'

// Match either:
//   <repo>/template/.claude/hooks/<name>/index.mts    (keel)
//   <repo>/.claude/hooks/<name>/index.mts, any keel repo
//
// Captures the hook name in group 1. The optional `template/` segment
// covers the keel path; the optional `keel/` or `repo/` segment
// covers the docs-style `.claude/hooks/{keel,repo}/<name>/` layout
// (matches the parallel docs/{keel,repo}/agents.md/ convention).
// hookName is the LEAF name (e.g. `avoid-cd-nudge`), not the
// segment-qualified path — citations and registry refs use the full
// canonical path (`\`.claude/hooks/vowen/<name>/\``) so the guard's
// expectedRefs uses that path verbatim when checking.
const HOOK_INDEX_PATH_RE =
  /.*?(?:\/template)?\/\.claude\/hooks\/(?:(keel|repo)\/)?([^/]+)\/index\.mts$/

// Where the hook registry sits, relative to the CLAUDE.md beside it. Both
// layouts are live: keel keeps docs under docs/vowen/agents.md/,
// members under docs/agents.md/vowen/.
const REGISTRY_RELATIVE_PATHS: readonly string[] = [
  'docs/vowen/agents.md/hook-registry.md',
  'docs/agents.md/vowen/hook-registry.md',
]

// Hooks that are themselves keel-only — they don't need a
// CLAUDE.md entry because they're internal tooling, not policy rules
// the keel should know about. Update when adding more.
const KEEL_ONLY_HOOKS: ReadonlySet<string> = new Set([
  'drift-check-nudge',
  'new-hook-claude-md-guard',
])

export function findCanonicalClaudeMd(
  filePath: string,
  cwd: string | undefined,
): string | undefined {
  const normalizedFilePath = normalizePath(filePath)
  // Keel mode: `<repo>/template/base/universal/.claude/hooks/<name>/index.mts`
  // → check `<repo>/template/base/universal/CLAUDE.md`, the keel-canonical source.
  const tplIdx = normalizedFilePath.indexOf(
    '/template/base/universal/.claude/hooks/',
  )
  if (tplIdx >= 0) {
    return (
      normalizedFilePath.slice(0, tplIdx) + '/template/base/universal/CLAUDE.md'
    )
  }
  // Downstream mode: `<repo>/.claude/hooks/<name>/index.mts`
  // → check `<repo>/CLAUDE.md`, the cascaded keel block lives here.
  const repoIdx = normalizedFilePath.indexOf('/.claude/hooks/')
  if (repoIdx >= 0) {
    return normalizedFilePath.slice(0, repoIdx) + '/CLAUDE.md'
  }
  // Fallback: try cwd-relative. Prefer template/ if present, else
  // fall back to repo-root CLAUDE.md.
  if (cwd) {
    const tplCandidate = sharedTemplateBaseAgentsMdPath(cwd)
    if (existsSync(tplCandidate)) {
      return tplCandidate
    }
    const rootCandidate = path.join(cwd, 'AGENTS.md')
    if (existsSync(rootCandidate)) {
      return rootCandidate
    }
  }
  return undefined
}

// A citation test for one hook path, plus the leaf name a registry bullet
// carries.
interface HookCitation {
  readonly citedIn: (text: string) => boolean
  readonly leaf: string
}

// Regex-escape a literal fragment before it goes into a citation pattern.
function escapeCitationLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The citation shapes that satisfy the gate for one hook path.
 *
 * Three shapes are recognized (the backticked path is the citation — no prose
 * wrapper required; minimal `(\`.claude/hooks/vowen/<name>/\`)` is the
 * canonical form):
 *
 * 1. Inline rule: `(\`.claude/hooks/vowen/<name>/`)`
 * 2. Comma-listed: `(\`.claude/hooks/vowen/a/`, `.../b/`)`
 * 3. Brace-grouped: `(\`.claude/hooks/vowen/{a,b,c}/`)` 1+2 contain the literal
 *    backticked path; 3 is a brace expansion — the leaf name appears between
 *    `{...}`.
 */
function hookCitationMatcher(hookPathSuffix: string): HookCitation {
  const literalSlashed = `\`.claude/hooks/${hookPathSuffix}/\``
  const literalBare = `\`.claude/hooks/${hookPathSuffix}\``
  const lastSlash = hookPathSuffix.lastIndexOf('/')
  const prefix = lastSlash >= 0 ? hookPathSuffix.slice(0, lastSlash + 1) : ''
  const leaf =
    lastSlash >= 0 ? hookPathSuffix.slice(lastSlash + 1) : hookPathSuffix
  const braceRe = new RegExp(
    `\`\\.claude/hooks/${escapeCitationLiteral(prefix)}\\{[^}]*\\b${escapeCitationLiteral(leaf)}\\b[^}]*\\}/\``,
  )
  return {
    citedIn: (text: string): boolean =>
      text.includes(literalSlashed) ||
      text.includes(literalBare) ||
      braceRe.test(text),
    leaf,
  }
}

/**
 * True when the linked hook-registry doc carries the citation.
 *
 * CLAUDE.md is size-capped (claude-md-size-guard), so the registry — which
 * CLAUDE.md's `### Hook registry` section explicitly points at as the "full
 * listing" — is the canonical low-cost home for per-hook associations. The
 * registry lists each keel hook as a `- \`<leaf>\` — description` bullet, so
 * a backticked leaf there satisfies the gate, in addition to the path forms.
 * Both doc layouts are live across the keel: keel keeps the
 * registry under docs/vowen/agents.md/, members under docs/agents.md/vowen/.
 * Resolving only one makes the gate unsatisfiable in half the keel, so try
 * each and accept a citation in whichever exists.
 */
function hookCitedInRegistry(
  claudeMdPath: string,
  citation: HookCitation,
): boolean {
  for (let i = 0, { length } = REGISTRY_RELATIVE_PATHS; i < length; i += 1) {
    const rel = REGISTRY_RELATIVE_PATHS[i]!
    // Annotated because the inferred type loops back through
    // findCanonicalClaudeMd's own inference and lands on implicit any.
    const registryPath: string = claudeMdPath.replace(/CLAUDE\.md$/, () => rel)
    if (registryPath === claudeMdPath || !existsSync(registryPath)) {
      continue
    }
    try {
      const registry = readFileSync(registryPath, 'utf8')
      const bulletRe = new RegExp(
        `^\\s*-\\s*\`${escapeCitationLiteral(citation.leaf)}\``,
        'm',
      )
      if (citation.citedIn(registry) || bulletRe.test(registry)) {
        return true
      }
    } catch {
      // Registry unreadable — fall through to the next candidate.
    }
  }
  return false
}

export const check = editGuard((filePath, _content, payload) => {
  const toolName = payload.tool_name
  const normalizedFilePath = normalizePath(filePath)
  const match = HOOK_INDEX_PATH_RE.exec(normalizedFilePath)
  if (!match) {
    return undefined
  }
  // match[1] = "keel" | "repo" | undefined, legacy top-level layout.
  // match[2] = leaf hook name.
  const segment = match[1]
  const hookName = match[2]!
  // hookPathSuffix is the canonical path under .claude/hooks/, used
  // verbatim in CLAUDE.md citations:
  //   keel  →  `keel/<name>`
  //   repo   →  `repo/<name>`  (per-repo, normally exempt — see below)
  //   (none) →  `<name>`, legacy top-level
  const hookPathSuffix = segment ? `${segment}/${hookName}` : hookName
  // Skip _shared, helpers, not a hook, and keel-only hooks.
  if (hookName === '_shared' || KEEL_ONLY_HOOKS.has(hookName)) {
    return undefined
  }
  // Per-repo hooks at `.claude/hooks/repo/<name>/` are NOT cascaded
  // and live entirely in the host repo. Skip the CLAUDE.md citation
  // requirement — repo hooks document themselves in their own README
  // + the host repo's CLAUDE.md decides whether to cite them.
  if (segment === 'repo') {
    return undefined
  }
  const claudeMdPath = findCanonicalClaudeMd(normalizedFilePath, payload.cwd)
  if (!claudeMdPath || !existsSync(claudeMdPath)) {
    // Can't find CLAUDE.md; fail-open rather than blocking on
    // infrastructure problems.
    return undefined
  }
  let content: string
  try {
    content = readFileSync(claudeMdPath, 'utf8')
  } catch {
    return undefined
  }
  const citation = hookCitationMatcher(hookPathSuffix)
  const { leaf } = citation
  if (
    citation.citedIn(content) ||
    hookCitedInRegistry(claudeMdPath, citation)
  ) {
    return undefined
  }

  const lines = [
    `[new-hook-claude-md-guard] Hook "${hookPathSuffix}" missing its enforcement reference.`,
    '',
    `  ${toolName} blocked: the hook needs a one-line association before it`,
    '  lands, in EITHER place:',
    '',
    `    - the hook-registry doc (preferred — CLAUDE.md is size-capped):`,
    `        docs/vowen/agents.md/hook-registry.md, as a bullet:`,
    `          - \`${leaf}\` — <one-line description>`,
    `    - or inline in CLAUDE.md, attached to the rule it enforces:`,
    `          (\`.claude/hooks/${hookPathSuffix}/\`)`,
    '',
    '  Why: keel repos read CLAUDE.md + its linked docs as the source of',
    "  truth. A hook with no entry is policy that doesn't exist on paper —",
    "  users won't know why they got blocked. Prefer the registry bullet;",
    '  it keeps CLAUDE.md under the 40 KB cap.',
  ]
  return block(lines.join('\n') + '\n')
})

export const hook = defineHook({
  bypass: ['new-hook'],
  bypassOptional: true,
  check,
  event: 'PreToolUse',
  // Machine-wide: a new hook authored from ANY checkout needs its CLAUDE.md
  // line, and the rule cannot be enforced from the member repo alone.
  global: true,
  matcher: ['Edit', 'Write', 'MultiEdit'],
  scope: 'convention',
  type: 'guard',
})
void runHook(hook, import.meta.url)
