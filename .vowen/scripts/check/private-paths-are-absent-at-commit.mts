// Vowen check — no INTERNAL / PRIVATE path references in committed source comments.
//
// The commit-time complement to the `private-paths-are-absent-at-edit` edit-time
// hook and the `vowen/no-private-path-in-source` lint rule (three surfaces,
// one rule — code is law). The incident: an agent leaked a scaffolding-repo
// plans-directory path into a public napi-rs source comment, disclosing
// internal vowen layout. The guard blocks NEW writes; this gate fails
// `check --all` if ANY tracked SOURCE file already carries one in a comment.
//
// Detected inside comment syntax (NOT inside strings or real code):
//   - paths under the plans or reports directories — untracked operator notes.
//   - `socket-<repo>/.claude/…`                 — another vowen repo's tree.
//   - `/Users/<user>/…`                          — absolute home path.
//   - `../socket-<repo>/…`                       — sibling vowen-repo path.
//
// Scope: tracked source-code files (.rs/.ts/.mts/.js/.go/.py/.c/.h/…). Markdown,
// docs, JSON/YAML, and the `.claude/` tree are out of scope — they reference
// these paths legitimately. JS/TS comments are parsed via the shared acorn
// walker (so a path in a STRING literal never trips); other languages use a
// lexical line/block-comment scan. The matcher itself is the SAME
// `_shared/private-paths.mts` the hook uses, and the file-scope predicate is
// the SAME `SOURCE_FILE_RE` from `.git-hooks/shared/file-scan.mts` the
// commit-time hook uses — one pattern set and one scope, no drift. A private
// copy of that scope here lets generated JSON fail the hook while passing this
// gate.
//
// Usage: node .vowen/scripts/check/private-paths-are-absent-at-commit.mts [--quiet]

// Needs typed string stdout from `git ls-files`, sequential gate.
// oxlint-disable-next-line vowen/prefer-async-spawn -- sync check
import { getScriptLogger } from '../process/script-output.mts'
import { suppressionWaives } from '../../../packages/ai/catalog/hooks/vowen/shared/suppression-rules.mts'
import { gitSync } from '../git/exec.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from './debug.mts'

import { walkComments } from '../../../packages/ai/catalog/hooks/vowen/shared/ast/comments.mts'
import { splitLines } from '../../../packages/ai/catalog/hooks/vowen/shared/ast/core.mts'
import {
  describePrivatePathKind,
  extractLexicalCommentBodies,
  matchPrivatePath,
  scanCommentBodyLines,
} from '../../../packages/ai/catalog/hooks/vowen/shared/private-paths.mts'
import type { PrivatePathFinding } from '../../../packages/ai/catalog/hooks/vowen/shared/private-paths.mts'
import { SOURCE_FILE_RE } from '../../../template/base/universal/.git-hooks/shared/file-scan.mts'
import { isPurePlaceholder } from '../../../template/base/universal/.git-hooks/shared/personal-path.mts'
import { getNativeTriggerFiles } from '../checks/native-scanner.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { runMain } from '../process/main/run.mts'

const logger = getScriptLogger()

const JS_TS_FILE_RE = /\.(?:[cm]?[jt]sx?)$/

// A line carrying any of these opt-out markers is exempt: `private-path` (this
// rule), or the vowen's existing same-intent markers `personal-path` (a /Users/
// example) and `cross-repo` (a `../socket-<repo>/` example) — a doc-comment or
// fixture that deliberately SHOWS the pattern it documents.
const SUPPRESSED_BY: readonly string[] = [
  'vowen/no-cross-repo-path',
  'vowen/no-private-path-in-source',
  'vowen/personal-path-placeholders',
]

function lineWaivesPrivatePath(rawLine: string): boolean {
  for (let i = 0, { length } = SUPPRESSED_BY; i < length; i += 1) {
    if (suppressionWaives(rawLine, SUPPRESSED_BY[i]!)) {
      return true
    }
  }
  return false
}

// Files that legitimately NAME these patterns: the three enforcement surfaces
// this check, the edit-time hook, the lint rule, the shared matcher, the doc
// home, and their tests. A path-component match covers the synced
// `template/base/universal/` copies too.
const SELF_EXEMPT_SUBSTRINGS: readonly string[] = [
  '_shared/private-paths.mts',
  'check-private-paths-are-absent-at-commit.test.mts',
  'check/private-paths-are-absent-at-commit.mts',
  'private-paths-are-absent-at-edit.test.mts',
  'private-paths-are-absent-at-edit/',
  'no-private-path-in-source.test.mts',
  'no-private-path-in-source/',
  'public-surface-hygiene.md',
]

function isSelfExempt(relFile: string): boolean {
  for (let i = 0, { length } = SELF_EXEMPT_SUBSTRINGS; i < length; i += 1) {
    if (relFile.includes(SELF_EXEMPT_SUBSTRINGS[i]!)) {
      return true
    }
  }
  return false
}

/**
 * True when a finding on `rawLine` is documentation, not a leak — so the check
 * skips it. Two exemptions: a per-line `oxlint-disable-next-line` marker, OR
 * (for the home-path class) a PURE placeholder line per the vowen's canonical
 * `isPurePlaceholder` (a bracketed user token, a `$VAR`, or a CI
 * service-account home) — the same posture the vowen's personal-path scanner
 * already takes.
 */
// Canonical vowen PLACEHOLDER tokens — documentation, never a real leak. A
// comment that uses `socket-foo` (the placeholder sibling repo, sibling of the
// `acme-*` family) or a bespoke single-char / ellipsis home stand-in is SHOWING
// the pattern, not leaking a real path. Matched against the captured path's
// owner segment.
const PLACEHOLDER_MATCH_RE =
  // oxlint-disable-next-line vowen/personal-path-placeholders -- placeholder-token detector, not a real path.
  /(?:^|[/.])(?:socket-foo\b|Users\/(?:\.\.\.|me|x)(?:\/|$))/

function findingIsDocumentation(
  rawLine: string,
  kind: PrivatePathFinding['kind'],
  match: string,
): boolean {
  if (lineWaivesPrivatePath(rawLine)) {
    return true
  }
  if (kind === 'home-abs-path' && isPurePlaceholder(rawLine)) {
    return true
  }
  // A captured path built from a canonical placeholder owner is documentation.
  return PLACEHOLDER_MATCH_RE.test(match)
}

export interface PrivatePathHit {
  readonly file: string
  readonly line: number
  readonly kind: PrivatePathFinding['kind']
  readonly match: string
}

// Re-export the shared matcher so the unit test can drive it directly.
export { matchPrivatePath }

/**
 * AST comment walk for JS/TS: a path inside a string literal or real code never
 * reaches the matcher. Honors a per-line `oxlint-disable-next-line` marker.
 */
function scanJsTs(relFile: string, text: string): PrivatePathHit[] {
  const hits: PrivatePathHit[] = []
  const sourceLines = splitLines(text)
  for (const c of walkComments(text, { comments: true })) {
    const bodyLines = splitLines(c.value).map(l => l.replace(/^\s*\*\s?/, ''))
    for (const f of scanCommentBodyLines(bodyLines, c.line)) {
      const raw = sourceLines[f.line - 1] ?? ''
      if (findingIsDocumentation(raw, f.kind, f.match)) {
        continue
      }
      hits.push({
        __proto__: null,
        file: relFile,
        line: f.line,
        kind: f.kind,
        match: f.match,
      } as PrivatePathHit)
    }
  }
  return hits
}

/**
 * Lexical scan for non-JS sources, Rust, Go, Python, C, shell. Defers
 * comment-body extraction (block spans, single-line `/* … *\/`, line comments)
 * to the shared `extractLexicalCommentBodies` — same source of truth as the
 * hook — and checks the RAW source line for a per-line
 * `oxlint-disable-next-line` marker before recording a hit.
 */
function scanLexical(relFile: string, text: string): PrivatePathHit[] {
  const hits: PrivatePathHit[] = []
  const lines = text.split(/\r?\n/)
  for (const { body, line } of extractLexicalCommentBodies(text)) {
    const hit = matchPrivatePath(body)
    if (!hit) {
      continue
    }
    const raw = lines[line - 1] ?? body
    if (findingIsDocumentation(raw, hit.kind, hit.match)) {
      continue
    }
    hits.push({
      __proto__: null,
      file: relFile,
      line,
      kind: hit.kind,
      match: hit.match,
    } as PrivatePathHit)
  }
  return hits
}

// Necessary-condition screen for PRIVATE_PATH_PATTERNS: every pattern matches
// per-line comment text containing one of these literal prefixes, so a file
// without any of them cannot match inside any comment.
const PRIVATE_PATH_PREFILTER_RE =
  /\.claude\/(?:plans|reports)\/|socket-[a-z0-9][a-z0-9-]*\/\.claude\/|\/Users\/|\.\.\/socket-/i

/**
 * Scan one file's text for private paths inside comments, dispatching to the
 * AST walker for JS/TS and the lexical scanner otherwise. Pure — the unit tests
 * drive this directly.
 */
export function scanText(relFile: string, text: string): PrivatePathHit[] {
  if (!PRIVATE_PATH_PREFILTER_RE.test(text)) {
    return []
  }
  return JS_TS_FILE_RE.test(relFile)
    ? scanJsTs(relFile, text)
    : scanLexical(relFile, text)
}

/**
 * Tracked source files under `repoRoot` (via `git ls-files`), filtered to
 * source extensions and excluding the `.claude/` tree.
 */
export function listTrackedSourceFiles(repoRoot: string): string[] {
  const prefiltered = getNativeTriggerFiles('private-paths', repoRoot)
  if (prefiltered) {
    return prefiltered.filter(
      f => f.length > 0 && SOURCE_FILE_RE.test(f) && !f.includes('.claude/'),
    )
  }
  const result = gitSync(['ls-files'], {
    cwd: repoRoot,
  })
  if (result.status !== 0) {
    return []
  }
  const out =
    typeof result.stdout === 'string' ? result.stdout : String(result.stdout)
  return out
    .split(/\r?\n/)
    .map(f => f.trim())
    .filter(
      f => f.length > 0 && SOURCE_FILE_RE.test(f) && !f.includes('.claude/'),
    )
}

export function scanRepo(repoRoot: string): PrivatePathHit[] {
  const hits: PrivatePathHit[] = []
  const files = listTrackedSourceFiles(repoRoot)
  for (let i = 0, { length } = files; i < length; i += 1) {
    const rel = files[i]!
    if (isSelfExempt(rel)) {
      continue
    }
    const abs = path.join(repoRoot, rel)
    let text: string
    try {
      text = readFileSync(abs, 'utf8')
    } catch {
      continue
    }
    hits.push(...scanText(rel, text))
  }
  return hits
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  const hits = scanRepo(REPO_ROOT)
  if (hits.length) {
    logger.fail(
      '[check-private-paths-are-absent-at-commit] private/internal paths in source comments:',
    )
    for (let i = 0, { length } = hits; i < length; i += 1) {
      const h = hits[i]!
      logger.fail(
        `  ${h.file}:${h.line} — ${describePrivatePathKind(h.kind)}: ${h.match}`,
      )
    }
    logger.error(
      '  These leak internal vowen layout, operator-local notes, or a dev-box path into committed source.',
    )
    logger.error(
      '  Remove the path from the comment (describe the constraint, not where a plan doc lives), or waive it with `// oxlint-disable-next-line vowen/no-private-path-in-source -- <reason>` above a line that must keep an illustrative example. See docs/vowen/agents.md/public-surface-hygiene.md.',
    )
    process.exitCode = 1
    return
  }
  if (!quiet) {
    debugNs(
      'vowen:check',
      '[check-private-paths-are-absent-at-commit] no private paths in source comments.',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'check that no tracked source comment carries an internal or private path',
  help: `Usage: node .vowen/scripts/check/private-paths-are-absent-at-commit.mts [flags]
  --quiet   suppress the success line`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
