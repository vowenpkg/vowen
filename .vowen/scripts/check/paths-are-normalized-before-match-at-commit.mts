#!/usr/bin/env node
/* @file Scan committed source for un-normalized path separator operations. */

import {
  getScriptLogger,
  writeScriptStderr,
} from '../process/script-output.mts'
// Needs typed string stdout from `git ls-files`, sequential gate.
// oxlint-disable-next-line vowen/prefer-async-spawn -- sync check
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { normalizePath } from './_shared/paths.mts'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import {
  createPathSubjectFacts,
  hasPathSubjectEvidence,
  isKnownPathCall,
  isPathSubject,
  isPathSubjectNormalized,
} from './paths/path-subject.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { PathSubjectFacts } from './paths/path-subject.mts'

// Source-code extensions to scan (TypeScript only — bundled .cjs/.mjs output
// is vendored/generated and intentionally excluded; see git ls-files filter).
// require-regex-comment: source file extension list for committed TS source only.
const SOURCE_FILE_RE = /\.(?:[cm]?tsx?|ts)$/

// Bundled / generated directories to skip.
// require-regex-comment: skip generated bundle, vendor, and node_modules dirs.
const SKIP_DIR_RE =
  /_shared\/(?:bundle|snapshot-bundle)\.cjs|\/node_modules\/|\/vendor\/|\/third_party\/|\/upstream\/|\/build\//

// require-regex-comment: matches separator-sensitive ops on a path-like ident.
const SEPARATOR_OP_RE =
  /\b(\w+)\s*\.\s*(?:(?:test|exec|match|replace|replaceAll)\s*\(\s*\/(?:\[\/\\\\]|\[\\\\\/]|\\\\)|endsWith\s*\(\s*['"`]\/|includes\s*\(\s*['"`]\/|split\s*\(\s*['"`]\/|startsWith\s*\(\s*['"`]\/)/

// require-regex-comment: matches a normalizePath()/toUnixPath() assignment in the window.
const NORMALIZE_CALL_RE = /\b(?:normalizePath|toUnixPath)\s*\(/

// The hand-rolled backslash→slash rewrite IS a normalization — flagging it
// tells the author to normalize a line that already normalizes. The lint
// rule `prefer-vowen-lib-normalize-path` owns nudging this idiom toward
// normalizePath().
// require-regex-comment: replace/replaceAll of a backslash/dual-separator regex with '/'.
const INLINE_NORMALIZE_IDIOM_RE =
  /\.\s*replace(?:All)?\s*\(\s*\/(?:\[\/\\\\]|\[\\\\\/]|\\\\)\/g?\s*,\s*['"`]\//

// require-regex-comment: full-line or block comment lead-in.
const COMMENT_LINE_RE = /^\s*(?:\/?\*|\/\/)/

// Test trees embed violation examples inside fixture strings and test names —
// a text scan can't tell those from live code, and the AST lint rule
// (vowen/paths-are-normalized-before-match-at-edit) is the authoritative gate for anything
// vitest-linted anyway. The belt's job is the trees lint doesn't reach.
// require-regex-comment: any test/ or tests/ path segment.
const TEST_TREE_RE = /(?:^|\/)tests?\//

export interface PathFinding {
  readonly file: string
  readonly line: number
  readonly text: string
  readonly varName: string
}

interface PathProvenance {
  readonly callBindings: Map<string, 'node:path' | 'node:url'>
  readonly factsByName: Map<string, PathSubjectFacts>
  readonly moduleBindings: Set<string>
}

function createPathProvenance(): PathProvenance {
  return {
    callBindings: new Map(),
    factsByName: new Map(),
    moduleBindings: new Set(),
  }
}

function getTextFacts(state: PathProvenance, name: string): PathSubjectFacts {
  let facts = state.factsByName.get(name)
  if (!facts) {
    facts = createPathSubjectFacts()
    state.factsByName.set(name, facts)
  }
  return facts
}

function recordPathModuleImport(clause: string, state: PathProvenance): void {
  // require-regex-comment: namespace import binding from node:path.
  const namespace = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(clause)
  if (namespace?.[1]) {
    state.moduleBindings.add(namespace[1])
  }
  // require-regex-comment: default import binding before an optional comma.
  const defaultImport = /^([A-Za-z_$][\w$]*)(?:\s*,|$)/.exec(clause)
  if (defaultImport?.[1]) {
    state.moduleBindings.add(defaultImport[1])
  }
}

function recordNamedPathImports(
  clause: string,
  source: 'node:path' | 'node:url',
  state: PathProvenance,
): void {
  const named = /\{([^}]+)\}/.exec(clause)?.[1]
  if (!named) {
    return
  }
  const specifiers = named.split(',')
  for (let i = 0, { length } = specifiers; i < length; i += 1) {
    const parts = specifiers[i]!.trim().split(/\s+as\s+/)
    const imported = parts[0]?.trim() ?? ''
    const local = parts[1]?.trim() || imported
    if (local && isKnownPathCall(imported, source)) {
      state.callBindings.set(local, source)
    }
  }
}

function recordPathImports(line: string, state: PathProvenance): void {
  // require-regex-comment: one-line ESM import from a Node path source or node:url.
  const match =
    /^\s*import\s+(.+?)\s+from\s+['"](node:path|node:url|path)['"]/.exec(line)
  if (!match) {
    return
  }
  const clause = match[1] ?? ''
  const source = match[2] === 'node:url' ? 'node:url' : 'node:path'
  if (source === 'node:path') {
    recordPathModuleImport(clause, state)
  }
  recordNamedPathImports(clause, source, state)
}

function recordCallAssignment(
  line: string,
  callIndex: number,
  lineIndex: number,
  state: PathProvenance,
): void {
  // require-regex-comment: identifier binding immediately before a call expression.
  const assignment = /\b([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*$/.exec(
    line.slice(0, callIndex),
  )
  if (assignment?.[1]) {
    getTextFacts(state, assignment[1]).pathEvidence.push(lineIndex)
  }
}

function recordPathArguments(
  args: string,
  lineIndex: number,
  state: PathProvenance,
): void {
  const argumentsList = args.split(',')
  for (let i = 0, { length } = argumentsList; i < length; i += 1) {
    const name = argumentsList[i]!.trim()
    if (/^[A-Za-z_$][\w$]*$/.test(name)) {
      getTextFacts(state, name).pathEvidence.push(lineIndex)
    }
  }
}

function recordTextWrites(
  line: string,
  lineIndex: number,
  state: PathProvenance,
): void {
  // require-regex-comment: declaration or simple assignment target before one equals sign.
  const writeRe =
    /(?:\b(?:const|let|var)\s+|^\s*)([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=(?!=)/g
  for (const match of line.matchAll(writeRe)) {
    getTextFacts(state, match[1] ?? '').resets.push(lineIndex)
  }
  // require-regex-comment: normalized assignment target and its normalizer call.
  const normalizedAssignment =
    /\b([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:normalizePath|toUnixPath)\s*\(/.exec(
      line,
    )
  if (normalizedAssignment?.[1]) {
    const facts = getTextFacts(state, normalizedAssignment[1])
    facts.normalizedAssignments.push(lineIndex)
    facts.pathEvidence.push(lineIndex)
  }
  // require-regex-comment: bare identifier passed to a recognized normalizer.
  const normalizedArgument =
    /\b(?:normalizePath|toUnixPath)\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/.exec(line)
  if (normalizedArgument?.[1]) {
    const facts = getTextFacts(state, normalizedArgument[1])
    facts.normalizedCalls.push({
      position: lineIndex,
      proximity: lineIndex,
    })
    facts.pathEvidence.push(lineIndex)
  }
}

function recordPathProvenance(
  line: string,
  lineIndex: number,
  state: PathProvenance,
): void {
  recordPathImports(line, state)
  recordTextWrites(line, lineIndex, state)

  // require-regex-comment: module member call with a shallow argument list.
  const memberCallRe =
    /\b([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/g
  for (const match of line.matchAll(memberCallRe)) {
    const receiver = match[1] ?? ''
    const name = match[2] ?? ''
    if (
      !state.moduleBindings.has(receiver) ||
      !isKnownPathCall(name, 'node:path')
    ) {
      continue
    }
    recordCallAssignment(line, match.index, lineIndex, state)
    recordPathArguments(match[3] ?? '', lineIndex, state)
  }

  // require-regex-comment: direct imported function call with a shallow argument list.
  const directCallRe = /\b([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/g
  for (const match of line.matchAll(directCallRe)) {
    const source = state.callBindings.get(match[1] ?? '')
    if (!source) {
      continue
    }
    recordCallAssignment(line, match.index, lineIndex, state)
    recordPathArguments(match[2] ?? '', lineIndex, state)
  }
}

function hasTextPathProvenance(
  state: PathProvenance,
  name: string,
  lineIndex: number,
): boolean {
  const facts = state.factsByName.get(name)
  if (!facts) {
    return false
  }
  return hasPathSubjectEvidence(facts, lineIndex)
}

function isTextSubjectNormalized(
  state: PathProvenance,
  name: string,
  lineIndex: number,
): boolean {
  const facts = state.factsByName.get(name)
  if (!facts) {
    return false
  }
  return isPathSubjectNormalized(facts, lineIndex, lineIndex)
}

// The authoritative gate is the `vowen/paths-are-normalized-before-match-at-edit` lint rule,
// so its sanctioned suppression clears this belt check too. Without this, a
// call site that legitimately needs the raw path (and carries the annotated
// oxlint disable) can pass lint and still red-light `check --all`, with no
// marker that clears both.
// require-regex-comment: the oxlint suppression comment for this rule, on the
// line itself or the line above it.
const LINT_SUPPRESSION_RE =
  /oxlint-disable-(?:next-)?line\b[^\n]*\bsocket\/paths-are-normalized-before-match-at-edit\b/

/**
 * True when `lines[index]` carries the rule's oxlint suppression, either
 * inline or as the preceding `oxlint-disable-next-line` comment.
 */
export function isLintSuppressed(
  lines: readonly string[],
  index: number,
): boolean {
  return (
    LINT_SUPPRESSION_RE.test(lines[index] ?? '') ||
    LINT_SUPPRESSION_RE.test(lines[index - 1] ?? '')
  )
}

/**
 * True when a `normalizePath(varName)` / `toUnixPath(varName)` call sits within
 * the 20 lines above the use, inclusive of the use line itself.
 */
export function hasNearbyNormalizeCall(
  lines: readonly string[],
  index: number,
  varName: string,
): boolean {
  const windowStart = Math.max(0, index - 20)
  for (let j = windowStart; j <= index; j += 1) {
    const wLine = lines[j] ?? ''
    if (NORMALIZE_CALL_RE.test(wLine) && wLine.includes(varName)) {
      return true
    }
  }
  return false
}

/**
 * True when the variable is BORN from a normalize call anywhere in the file.
 * Assignment provenance beats proximity: `const x = normalizePath(…)` makes `x`
 * normalized at every later use, however far from the assignment.
 */
export function hasNormalizeAssignment(
  lines: readonly string[],
  varName: string,
): boolean {
  const assignRe = new RegExp(
    `\\b${varName}\\s*=\\s*(?:normalizePath|toUnixPath)\\(`,
  )
  for (let j = 0, { length } = lines; j < length; j += 1) {
    if (assignRe.test(lines[j] ?? '')) {
      return true
    }
  }
  return false
}

/**
 * True when the path variable used at `index` is proven normalized, by a
 * nearby normalize call or by assignment provenance.
 */
export function isPathVarNormalized(
  lines: readonly string[],
  index: number,
  varName: string,
): boolean {
  return (
    hasNearbyNormalizeCall(lines, index, varName) ||
    hasNormalizeAssignment(lines, varName)
  )
}

/**
 * Scan the raw text of a source file for un-normalized path operations.
 * Returns one finding per affected line.
 */
export function scan(filePath: string, rawText: string): PathFinding[] {
  const findings: PathFinding[] = []
  const lines = rawText.split(/\r?\n/)
  const pathProvenance = createPathProvenance()
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    if (!COMMENT_LINE_RE.test(line)) {
      recordPathProvenance(line, i, pathProvenance)
    }
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    if (COMMENT_LINE_RE.test(line)) {
      continue
    }
    const m = SEPARATOR_OP_RE.exec(line)
    if (!m) {
      continue
    }
    if (INLINE_NORMALIZE_IDIOM_RE.test(line)) {
      continue
    }
    if (isLintSuppressed(lines, i)) {
      continue
    }
    const varName = m[1] ?? ''
    if (
      !isPathSubject(varName, {
        hasPathProvenance: hasTextPathProvenance(pathProvenance, varName, i),
      })
    ) {
      continue
    }
    if (!isTextSubjectNormalized(pathProvenance, varName, i)) {
      findings.push({
        file: filePath,
        line: i + 1,
        text: line.trim(),
        varName,
      })
    }
  }
  return findings
}

export function main(): void {
  const quiet = process.argv.includes('--quiet')

  const lsResult = spawnSync(
    'git',
    ['ls-files', '--', '*.mts', '*.ts', '*.cts'],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: 'pipe',
    },
  )

  const files: string[] =
    lsResult.status === 0
      ? (typeof lsResult.stdout === 'string'
          ? lsResult.stdout
          : String(lsResult.stdout)
        )
          .split(/\r?\n/)
          .map(f => f.trim())
          .filter(
            f => f.length > 0 && SOURCE_FILE_RE.test(f) && !SKIP_DIR_RE.test(f),
          )
          .map(f => path.join(REPO_ROOT, f))
      : []

  const allFindings: PathFinding[] = []

  for (let i = 0; i < files.length; i += 1) {
    const file = files[i]!
    if (!existsSync(file)) {
      continue
    }
    // Skip the normalize helper itself.
    if (/\/paths\/normalize\.[mc]?[jt]s$/.test(normalizePath(file))) {
      continue
    }
    // Skip this check script itself.
    if (file.endsWith('paths-are-normalized-before-match-at-commit.mts')) {
      continue
    }
    // Skip test trees — fixture strings + test names embed violation
    // examples the text scan can't distinguish from live code; the AST rule
    // is the authoritative gate there (see TEST_TREE_RE).
    if (TEST_TREE_RE.test(normalizePath(file))) {
      continue
    }
    let raw: string
    try {
      raw = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const findings = scan(file, raw)
    for (let j = 0; j < findings.length; j += 1) {
      allFindings.push(findings[j]!)
    }
  }

  if (allFindings.length === 0) {
    if (!quiet) {
      getScriptLogger().write(
        '[paths-are-normalized-before-match-at-commit] all clean — no un-normalized path operations.\n',
      )
    }
    process.exitCode = 0
    return
  }

  writeScriptStderr(
    `[paths-are-normalized-before-match-at-commit] ${allFindings.length} un-normalized path operation${allFindings.length === 1 ? '' : 's'} found:\n`,
  )
  for (let i = 0; i < allFindings.length; i += 1) {
    const f = allFindings[i]!
    const rel = path.relative(REPO_ROOT, f.file)
    writeScriptStderr(`  ${rel}:${f.line}  '${f.varName}' — ${f.text}\n`)
  }
  writeScriptStderr(
    '\nPath-like variables used in separator-sensitive operations must be\n' +
      'normalized first via `normalizePath()` from `.vowen/scripts/paths/normalize.mts`\n' +
      'or `toUnixPath()` in the 20-line window before the operation.\n\n' +
      'Reference: docs/vowen/agents.md/paths-are-normalized-before-match-at-edit.md\n',
  )
  process.exitCode = 1
  return
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks committed source normalizes path-like variables before separator-sensitive operations',
  help: `Usage: node .vowen/scripts/check/paths-are-normalized-before-match-at-commit.mts [flags]

  --quiet  silent on clean`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
