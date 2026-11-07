/*
 * @file Pure scanners for Win32 portability hazards.
 *
 *   Every class here shipped a real Win32-specific CI failure, each failing
 *   OPEN (a skipped gate, a silent allow, a "rotating flake") rather than
 *   loud — full catalog + canonical fixes: docs/vowen/agents.md/windows-gotchas.md.
 *
 *   ERROR when a scanned source file contains:
 *     1. A pnpm/npm/npx/yarn spawn with no `shell:` option in the same call —
 *        `.cmd` shims cannot execute unshelled on Win32 (the
 *        version-bump-order gate silently vanished on every Win32 run).
 *     2. `new URL(…).pathname` — yields `/D:/…` on Win32; any resolve
 *        doubles the drive. Use `fileURLToPath(new URL(…))`.
 *     3. `process.platform === 'win32'`, either operand order — use the
 *        canonical `isWin32` from `@fleet/lib-stable/constants/platform`.
 *     4. A short raw `timeout: <ms>` (≤ 15000) on a `spawn`/`spawnSync` for a
 *        LOCAL process — Win32 process creation (a `.cmd`/`.bat` shim via
 *        cmd.exe, no cheap fork) spikes under CI load and blows a POSIX-fine
 *        timeout, killing a slow-but-alive probe → empty output → a guard
 *        fails OPEN. Wrap it in `spawnTimeoutMs(<ms>)` (_shared/spawn-timeout).
 *        A NETWORK spawn (`gh api`, `gh pr list`) keeps its raw bounded timeout
 *        and opts out with a `// win-timeout: network` note inside the call.
 *
 *   Scans template/base/universal/{scripts,.claude/hooks,.config,.git-hooks} + the
 *   keel-owned scripts/repo — the keel-shipped executable surface.
 *   String/comment content is stripped before matching (scanners parse at
 *   command position, never substring over prose).
 *
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { parseSync } from 'rolldown/utils'

import { REPO_ROOT } from '../../paths.mts'
import { isNeverGated } from '../../lint/format-scope.mts'
const SCAN_ROOTS = [
  'template/base/universal/scripts',
  'template/base/universal/.claude/hooks',
  'template/base/universal/.config',
  'template/base/universal/.git-hooks',
  'scripts/repo',
]

const SKIP_SEGMENTS = new Set([
  '_dist',
  '_shared',
  'build',
  'coverage',
  'dist',
  'node_modules',
])

export interface PortabilityHit {
  readonly file: string
  readonly line: number
  readonly rule:
    | 'cmd-shim'
    | 'url-pathname'
    | 'platform-literal'
    | 'spawn-timeout'
  readonly snippet: string
}

// One blanked run of inert source: the replacement text, plus the index the
// outer scan resumes from.
export interface InertSpan {
  readonly text: string
  readonly next: number
}

// Blank a `//` comment out to (but not including) its terminating newline.
export function blankLineCommentSpan(
  src: string,
  index: number,
  length: number,
): InertSpan {
  let i = index
  let text = ''
  while (i < length && src.charCodeAt(i) !== 10 /* '\n' */) {
    text += ' '
    i += 1
  }
  return { text, next: i }
}

// Blank a `/* … */` comment, keeping its newlines so line numbers survive.
export function blankBlockCommentSpan(
  src: string,
  index: number,
  length: number,
): InertSpan {
  let i = index
  let text = ''
  while (
    i < length &&
    !(
      src.charCodeAt(i) === 42 /* '*' */ &&
      src.charCodeAt(i + 1) === 47 /* '/' */
    )
  ) {
    text += src.charCodeAt(i) === 10 /* '\n' */ ? '\n' : ' '
    i += 1
  }
  return { text: `${text}  `, next: i + 2 }
}

// Blank a string or template literal, keeping both quote chars so the scan
// still sees a call's argument positions.
export function blankQuotedSpan(
  src: string,
  index: number,
  length: number,
): InertSpan {
  const quote = src[index]!
  let i = index + 1
  let text = quote
  while (i < length && src[i] !== quote) {
    if (src.charCodeAt(i) === 92 /* '\\' */) {
      text += '  '
      i += 2
      continue
    }
    text += src.charCodeAt(i) === 10 /* '\n' */ ? '\n' : ' '
    i += 1
  }
  return { text: `${text}${src[i] ?? ''}`, next: i + 1 }
}

// Strip line/block comments and string/template literals so prose (docs in
// comments, fixture strings, this check's own messages) can't be harvested as
// findings. Replaces each with same-length spaces to keep line numbers.
export function stripInertText(src: string): string {
  let out = ''
  let i = 0
  const n = src.length
  while (i < n) {
    const ch = src[i]!
    const next = src[i + 1]
    const span =
      ch === '/' && next === '/'
        ? blankLineCommentSpan(src, i, n)
        : ch === '/' && next === '*'
          ? blankBlockCommentSpan(src, i, n)
          : ch === "'" || ch === '"' || ch === '`'
            ? blankQuotedSpan(src, i, n)
            : undefined
    if (span) {
      out += span.text
      i = span.next
      continue
    }
    out += ch
    i += 1
  }
  return out
}

// A pnpm/npm/npx/yarn spawn call whose OPTIONS (to the matching close paren of
// the call) carry no `shell:` key. The binary name sits in a string literal,
// so match against the RAW source at positions the STRIPPED source proves are
// call sites.
export function scanCmdShimSpawns(raw: string): number[] {
  const stripped = stripInertText(raw)
  const lines: number[] = []
  // spawn/spawnSync call heads in executable code.
  const headRe = /\b(?:spawn|spawnSync)\s*\(/g
  let m: RegExpExecArray | null
  while ((m = headRe.exec(stripped)) !== null) {
    const start = m.index
    // First argument in RAW source: a quoted bin name?
    const rawSlice = raw.slice(start, start + 160)
    // Matches a `spawn(`/`spawnSync(` call head whose first argument is a
    // quoted `npx`/`npm`/`pnpm`/`yarn` bin name — the shims that need `shell:`.
    if (
      !/^\s*(?:spawn|spawnSync)\s*\(\s*['"](?:np[x]|npm|pnpm|yarn)['"]/.test(
        rawSlice,
      )
    ) {
      continue
    }
    // Walk the stripped source to the call's closing paren; a `shell:` key
    // anywhere inside the call, options object, satisfies the rule.
    let depth = 0
    let end = start
    for (let i = start; i < stripped.length; i += 1) {
      const c = stripped[i]
      if (c === '(') {
        depth += 1
      } else if (c === ')') {
        depth -= 1
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    const callBodyRaw = raw.slice(start, end + 1)
    if (!/\bshell\s*:/.test(callBodyRaw)) {
      lines.push(raw.slice(0, start).split(/\r?\n/).length)
    }
  }
  return lines
}

function hasWebUrlArguments(
  args: Array<{ value?: unknown | undefined }>,
): boolean {
  const first =
    typeof args[0]?.value === 'string' ? args[0].value.trimStart() : ''
  const originUrl = typeof args[1]?.value === 'string' ? args[1].value : ''
  return (
    /^https?:\/\//i.test(first) ||
    (/^https?:\/\//i.test(originUrl) && !/^[a-z][a-z\d+.-]*:/i.test(first))
  )
}

function webUrlPathnameEnds(raw: string): Set<number> {
  const ends = new Set<number>()
  if (!/https?:/i.test(raw)) {
    return ends
  }
  const parsed = parseSync('source.ts', raw)
  if (parsed.errors.length) {
    return ends
  }
  const pending: unknown[] = [parsed.program]
  while (pending.length) {
    const value = pending.pop()
    if (!value || typeof value !== 'object') {
      continue
    }
    const node = value as Record<string, unknown>
    pending.push(...Object.values(node))
    if (node['type'] !== 'MemberExpression' || node['computed']) {
      continue
    }
    const property = node['property'] as Record<string, unknown>
    const receiver = node['object'] as Record<string, unknown>
    const callee = receiver?.['callee'] as Record<string, unknown> | undefined
    if (
      property['name'] !== 'pathname' ||
      receiver?.['type'] !== 'NewExpression' ||
      callee?.['name'] !== 'URL'
    ) {
      continue
    }
    const args = receiver['arguments'] as Array<{ value?: unknown | undefined }>
    if (hasWebUrlArguments(args)) {
      ends.add(node['end'] as number)
    }
  }
  return ends
}

export function scanUrlPathname(raw: string): number[] {
  const stripped = stripInertText(raw)
  const lines: number[] = []
  const re = /\)\s*\.pathname\b/g
  const webEnds = webUrlPathnameEnds(raw)
  let m: RegExpExecArray | null
  while ((m = re.exec(stripped)) !== null) {
    // Only filesystem URL receivers: relative URLs based on import.meta.url or
    // explicit file: URLs. HTTP/browser route pathnames are URL strings, not
    // filesystem paths, and remain safe on Win32.
    const before = stripped.slice(Math.max(0, m.index - 200), m.index)
    const rawBefore = raw.slice(Math.max(0, m.index - 200), m.index)
    if (!/\bnew\s+URL\s*\(/.test(before)) {
      continue
    }
    if (webEnds.has(m.index + m[0].length)) {
      continue
    }
    // Module-relative and explicit file URLs resolve to local filesystem paths.
    if (/import\.meta\.url|['"]file:/i.test(rawBefore)) {
      lines.push(stripped.slice(0, m.index).split(/\r?\n/).length)
    }
  }
  return lines
}

export function scanPlatformLiteral(raw: string): number[] {
  const lines: number[] = []
  const rawLines = raw.split(/\r?\n/)
  for (let i = 0, { length } = rawLines; i < length; i += 1) {
    const stripped = stripInertText(rawLines[i]!)
    // The literal lives in a string, so test the RAW line but require the
    // comparison operator to survive stripping (i.e. executable code).
    if (
      /process\.platform\s*[!=]==?\s*['"]win32['"]|['"]win32['"]\s*[!=]==?\s*process\.platform/.test(
        rawLines[i]!,
      ) &&
      /process\.platform\s*[!=]==?|[!=]==?\s*process\.platform/.test(stripped)
    ) {
      lines.push(i + 1)
    }
  }
  return lines
}

// Below this ceiling a raw spawn timeout is a "probe" budget — short enough
// that Win32 process-creation latency under CI load can blow it and kill a
// live process. Longer budgets (a `pnpm install`, a 30s codegen) aren't at
// risk of a spawn-latency kill, so they're left alone.
export const SHORT_SPAWN_TIMEOUT_CEILING_MS = 15_000

// A `spawn`/`spawnSync` call whose options carry a SHORT raw numeric
// `timeout: <ms>` (not `spawnTimeoutMs(...)`) and no `win-timeout:` opt-out.
// Detects the timeout literal in the STRIPPED body (executable code only, so a
// `timeout:` in a comment/string can't false-match) and the opt-out in the RAW
// body (the annotation IS a comment). Mirrors scanCmdShimSpawns' paren walk.
export function scanSpawnTimeouts(raw: string): number[] {
  const stripped = stripInertText(raw)
  const lines: number[] = []
  const headRe = /\b(?:spawn|spawnSync)\s*\(/g
  let m: RegExpExecArray | null
  while ((m = headRe.exec(stripped)) !== null) {
    const start = m.index
    let depth = 0
    let end = start
    for (let i = start; i < stripped.length; i += 1) {
      const c = stripped[i]
      if (c === '(') {
        depth += 1
      } else if (c === ')') {
        depth -= 1
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    const tm = /\btimeout\s*:\s*([0-9_]+)/.exec(stripped.slice(start, end + 1))
    if (!tm) {
      continue
    }
    if (/win-timeout:/.test(raw.slice(start, end + 1))) {
      continue
    }
    if (Number(tm[1]!.replace(/_/g, '')) > SHORT_SPAWN_TIMEOUT_CEILING_MS) {
      continue
    }
    lines.push(raw.slice(0, start + tm.index).split(/\r?\n/).length)
  }
  return lines
}

export function scanFile(filePath: string): PortabilityHit[] {
  const raw = readFileSync(filePath, 'utf8')
  const rel = path.relative(REPO_ROOT, filePath)
  const hits: PortabilityHit[] = []
  for (const line of scanCmdShimSpawns(raw)) {
    hits.push({
      file: rel,
      line,
      rule: 'cmd-shim',
      // oxlint-disable-next-line keel/no-npx-dlx -- the token under test
      snippet: 'pnpm/npm/npx/yarn spawn without a `shell:` option',
    })
  }
  for (const line of scanUrlPathname(raw)) {
    hits.push({
      file: rel,
      line,
      rule: 'url-pathname',
      snippet: 'new URL(…).pathname used as a filesystem path',
    })
  }
  for (const line of scanPlatformLiteral(raw)) {
    hits.push({
      file: rel,
      line,
      rule: 'platform-literal',
      snippet: "process.platform compared to 'win32'",
    })
  }
  // spawn-timeout applies to HOOKS only: a PreToolUse guard whose probe is
  // killed by a too-tight win32 timeout fails OPEN *silently*. A script that
  // times out fails LOUD, non-zero exit, so it isn't the silent-hole this
  // rule guards — and scripts can't cleanly import the hook-tier _shared helper.
  if (normalizePath(rel).includes('.claude/hooks/')) {
    for (const line of scanSpawnTimeouts(raw)) {
      hits.push({
        file: rel,
        line,
        rule: 'spawn-timeout',
        snippet: 'short raw spawn timeout — wrap in spawnTimeoutMs()',
      })
    }
  }
  return hits
}

export function walk(dir: string, out: string[]): void {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const name = entries[i]!
    if (name.startsWith('.') && name !== '.claude' && name !== '.config') {
      continue
    }
    if (SKIP_SEGMENTS.has(name)) {
      continue
    }
    const full = path.join(dir, name)
    let st
    try {
      st = statSync(full)
    } catch {
      continue
    }
    if (st.isDirectory()) {
      walk(full, out)
    } else if (/\.(?:js|mjs|mts|ts)$/.test(name) && !/\.d\.m?ts$/.test(name)) {
      out.push(full)
    }
  }
}

export function scanRepo(repoRoot: string): PortabilityHit[] {
  const files: string[] = []
  for (let i = 0, { length } = SCAN_ROOTS; i < length; i += 1) {
    const root = SCAN_ROOTS[i]!
    walk(path.join(repoRoot, root), files)
  }
  const hits: PortabilityHit[] = []
  for (let i = 0, { length } = files; i < length; i += 1) {
    const f = files[i]!
    if (isNeverGated(normalizePath(path.relative(repoRoot, f)))) {
      continue
    }
    hits.push(...scanFile(f))
  }
  return hits
}
