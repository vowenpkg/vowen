// Vowen check — error messages are thorough, no vague-only throws.
//
// Commit-time complement to the `error-messages-are-thorough-at-edit` Stop hook. The
// reminder grades the error-message strings in code BLOCKS the assistant wrote
// this turn; this check grades the same shape across the COMMITTED source tree,
// so a vague message that slipped in before the hook existed (or in a turn the
// hook didn't see) still gets swept. Same edit-nudge + commit-check twin
// pattern as env-kill-switches-are-absent-at-edit / env-kill-switches-are-absent-at-commit.
//
// The vowen rule (CLAUDE.md "Error messages"): an error message is UI — the
// reader should fix the problem from the message alone (what / where / saw vs.
// wanted / fix). A bare `throw new Error("invalid")` fails on all four.
//
// Detection + grading are SHARED with the reminder via
// `.claude/hooks/vowen/shared/error-message-quality.mts` (ERROR_CLASS_RE +
// gradeMessage) and `_shared/ast/literals.mts` (findThrowNew), so the two surfaces never
// drift. AST-based: `findThrowNew` walks every `throw new <Ctor>(…)`, then the
// static-string first arg runs through `gradeMessage`. Template literals with
// interpolation, identifiers, and any message carrying a colon / quoted value /
// length > 40 clear the bar, presumed specific.
//
// Scope: the repo's own source trees (src / scripts / packages), skipping
// build output, vendored trees, node_modules, tests + fixtures, and the
// `.claude/` hook tree (the reminder + the guard fixtures legitimately name the
// vague phrases). Reporting-only candidates the human rewrites; never auto-fixed
// the right specific message needs judgment.
//
// Usage: node .vowen/scripts/check/error-messages-are-thorough-at-commit.mts [--quiet]

import { getScriptLogger } from '../process/script-output.mts'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parseSync } from 'rolldown/utils'

import { debugNs } from './debug.mts'
import { normalizePath } from './shared/paths.mts'

import {
  ERROR_CLASS_RE,
  gradeMessage,
} from '../../../packages/ai/catalog/hooks/vowen/shared/error-message-quality.mts'
import { REPO_ROOT } from '../paths.mts'
import { SCRIPT_SOURCE_EXTENSIONS } from '../constants/source-extensions.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

// Top-level source trees to scan, when present. Others (test/, docs/, the
// `.claude/` hook tree) are intentionally out of scope.
const SCAN_ROOTS = ['src', 'scripts', 'packages']

// Directories never worth walking: build output, vendored trees, deps, and the
// test/fixtures corpora, fixture files legitimately carry bad messages.
const SKIP_DIRS = new Set([
  '.git',
  '.next',
  'build',
  'coverage',
  'dist',
  'fixtures',
  'node_modules',
  'out',
  'pkg-node',
  'pkg-node-dev',
  'target',
  'upstream',
  'vendor',
])

// Path fragments (normalized to `/`) whose files are exempt: they legitimately
// author the vague phrases (the shared classifier + the reminder that consumes
// it), and test files, fixtures of bad messages.
const SELF_EXEMPT_FRAGMENTS = [
  '_shared/error-message-quality',
  'error-messages-are-thorough-at-edit/',
  'check/error-messages-are-thorough-at-commit',
]

export interface VagueThrow {
  readonly file: string
  readonly line: number
  readonly errorClass: string
  readonly message: string
  readonly label: string
  readonly hint: string
}

export function isExempt(relFile: string): boolean {
  const normalized = normalizePath(relFile)
  if (normalized.endsWith('.test.mts') || normalized.endsWith('.test.ts')) {
    return true
  }
  for (let i = 0, { length } = SELF_EXEMPT_FRAGMENTS; i < length; i += 1) {
    if (normalized.includes(SELF_EXEMPT_FRAGMENTS[i]!)) {
      return true
    }
  }
  return false
}

function isScannable(filePath: string): boolean {
  const ext = path.extname(filePath)
  return SCRIPT_SOURCE_EXTENSIONS.includes(ext)
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = []
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return out
  }
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const name = entries[i]!
    if (name.startsWith('.') || SKIP_DIRS.has(name)) {
      continue
    }
    const abs = path.join(dir, name)
    let isDir = false
    try {
      isDir = statSync(abs).isDirectory()
    } catch {
      continue
    }
    if (isDir) {
      out.push(...collectSourceFiles(abs))
    } else if (isScannable(abs)) {
      out.push(abs)
    }
  }
  return out
}

interface AstLikeNode {
  readonly type?: unknown
  readonly start?: unknown
  readonly argument?: AstLikeNode | null | undefined
  readonly callee?: AstLikeNode | null | undefined
  readonly name?: unknown
  readonly arguments?: readonly AstLikeNode[] | undefined
  readonly value?: unknown
}

function lineNumberAtOffset(text: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1
    }
  }
  return line
}

function extractVagueThrowHit(
  relFile: string,
  text: string,
  node: AstLikeNode,
): VagueThrow | undefined {
  const arg = node.argument
  if (!arg || arg.type !== 'NewExpression') {
    return undefined
  }
  const callee = arg.callee
  if (
    !callee ||
    callee.type !== 'Identifier' ||
    typeof callee.name !== 'string' ||
    !ERROR_CLASS_RE.test(callee.name)
  ) {
    return undefined
  }
  const first = arg.arguments?.[0]
  const rawMessage =
    first && first.type === 'Literal' && typeof first.value === 'string'
      ? first.value
      : ''
  const message = rawMessage.trim()
  const grade = gradeMessage(message)
  if (!grade || typeof node.start !== 'number') {
    return undefined
  }
  return {
    file: relFile,
    line: lineNumberAtOffset(text, node.start),
    errorClass: callee.name,
    message,
    label: grade.label,
    hint: grade.hint,
  }
}

function pushNodeChildren(node: object, pending: unknown[]): void {
  const values: readonly unknown[] = Object.values(node)
  for (let i = values.length - 1; i >= 0; i -= 1) {
    const child = values[i]
    if (Array.isArray(child)) {
      for (let j = child.length - 1; j >= 0; j -= 1) {
        const item = child[j]
        if (item && typeof item === 'object') {
          pending.push(item)
        }
      }
    } else if (child && typeof child === 'object') {
      pending.push(child)
    }
  }
}

export function scanFile(relFile: string, text: string): VagueThrow[] {
  if (!text.includes('throw') || !text.includes('new')) {
    return []
  }
  const parsed = parseSync(relFile, text, { preserveParens: false })
  if (parsed.errors.length > 0) {
    return []
  }
  const hits: VagueThrow[] = []
  const pending: unknown[] = [parsed.program]
  while (pending.length > 0) {
    const current = pending.pop()
    if (!current || typeof current !== 'object') {
      continue
    }
    const node = current as AstLikeNode
    if (node.type === 'ThrowStatement') {
      const hit = extractVagueThrowHit(relFile, text, node)
      if (hit) {
        hits.push(hit)
      }
    }
    pushNodeChildren(current, pending)
  }
  return hits
}

export function scanRepo(repoRoot: string): VagueThrow[] {
  const hits: VagueThrow[] = []
  for (let i = 0, { length } = SCAN_ROOTS; i < length; i += 1) {
    const root = path.join(repoRoot, SCAN_ROOTS[i]!)
    for (const abs of collectSourceFiles(root)) {
      const relFile = path.relative(repoRoot, abs)
      if (isExempt(relFile)) {
        continue
      }
      let text: string
      try {
        text = readFileSync(abs, 'utf8')
      } catch {
        continue
      }
      hits.push(...scanFile(relFile, text))
    }
  }
  return hits
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')
  const hits = scanRepo(REPO_ROOT)
  if (hits.length) {
    logger.fail(
      '[check-error-messages-are-thorough-at-commit] vague-only error messages (state what / where / saw-vs-wanted / fix):',
    )
    for (let i = 0, { length } = hits; i < length; i += 1) {
      const h = hits[i]!
      logger.fail(
        `  ${h.file}:${h.line} — throw new ${h.errorClass}("${h.message}")`,
      )
      logger.error(`      ${h.label}: ${h.hint}`)
    }
    process.exitCode = 1
    return
  }
  if (!quiet) {
    debugNs(
      'vowen:check',
      '[check-error-messages-are-thorough-at-commit] no vague-only error messages.',
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks the committed source tree for vague-only error messages',
  help: `Usage: node .vowen/scripts/check/error-messages-are-thorough-at-commit.mts [flags]

  --quiet  suppress the pass message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
