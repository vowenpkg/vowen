#!/usr/bin/env node
/**
 * @file Forbid internal barrel files across repository source trees (`src/`,
 *   `scripts/`, `packages/`, `.vowen/scripts/`): modules whose entire body
 *   consists solely of re-export statements (`export ... from '...'` /
 *   `export * from '...'`). Public package entrypoints declared in
 *   `package.json`, declaration files (`*.d.{ts,mts,cts}`), and explicitly
 *   documented facade boundaries are allowed.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import { openCleanBlobScope } from './blob-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import {
  collectFiles,
  getActiveRepoFileIndex,
  readTextCached,
  toPosix,
} from './shared.mts'

export interface BarrelFileViolation {
  file: string
  line: number
  rule: 'no-barrel-file'
  message: string
}

export interface BarrelFileSummary {
  ok: boolean
  scannedFiles: number
  violations: BarrelFileViolation[]
}

// Source extensions subject to the internal barrel check.
const SOURCE_EXT_RE = /\.[cm]?[jt]s$/u
// Ambient declaration shims are type-only surfaces, not runtime barrels.
const DECLARATION_FILE_RE = /\.d\.[cm]?ts$/u
// Test files are excluded from the source barrel check.
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]s$/u
// Published package root entrypoints and vendored pasta packages.
const PACKAGE_ROOT_ENTRY_RE =
  /^packages\/(?:pasta\/packages\/.+|[^/]+\/(?:src\/)?index\.[cm]?[jt]s)$/u
// Public @vowen/utilities facades and codemod source inputs.
const PASTA_FACADE_PREFIXES = [
  'packages/pasta/src/',
  'packages/pasta/codemods/source/',
] as const
// Explicitly documented internal boundaries (bundler entry, hook _shared, compat shim).
const ALLOWED_FACADE_PATHS = new Set([
  '.vowen/scripts/publish-shared.mts',
  '.vowen/scripts/util/coverage-v8.mts',
  'packages/ai/catalog/hooks/vowen/shared/excluded-entry.mts',
  'packages/ai/catalog/hooks/vowen/shared/normalize-path.mts',
])

// Matches one ES/TS re-export statement (`export [type] * [as ns] from '...'`
// or `export [type] { ... } from '...'`).
const REEXPORT_STMT_RE =
  /^export\s+(?:type\s+)?(?:\*(?:\s+as\s+[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*)?|\{[^}]*\})\s+from\s+(?:'[^'\n]+'|"[^"\n]+")\s*;?\s*/u

function consumeQuotedLiteral(
  source: string,
  start: number,
  quote: string,
): { text: string; nextIndex: number } {
  let out = quote
  let index = start + 1
  const len = source.length
  while (index < len) {
    const cur = source[index]!
    out += cur
    index += 1
    if (cur === '\\' && index < len) {
      out += source[index]!
      index += 1
      continue
    }
    if (cur === quote) {
      break
    }
  }
  return { text: out, nextIndex: index }
}

function skipBlockComment(source: string, start: number): number {
  let index = start + 2
  const len = source.length
  while (index < len && !(source[index] === '*' && source[index + 1] === '/')) {
    index += 1
  }
  return index + 2
}

function stripComments(source: string): string {
  let out = ''
  let index = 0
  const len = source.length
  while (index < len) {
    const ch = source[index]!
    const next = source[index + 1]
    if (ch === "'" || ch === '"' || ch === '`') {
      const lit = consumeQuotedLiteral(source, index, ch)
      out += lit.text
      index = lit.nextIndex
      continue
    }
    if (ch === '/' && next === '/') {
      const nl = source.indexOf('\n', index + 2)
      index = nl === -1 ? len : nl
      continue
    }
    if (ch === '/' && next === '*') {
      index = skipBlockComment(source, index)
      out += ' '
      continue
    }
    out += ch
    index += 1
  }
  return out
}

function skipLeadingWhitespaceAndComments(
  source: string,
  start: number,
): number {
  let index = start
  const len = source.length
  while (index < len) {
    const ch = source[index]!
    if (
      ch === ' ' ||
      ch === '\t' ||
      ch === '\n' ||
      ch === '\r' ||
      ch === '\v' ||
      ch === '\f' ||
      ch === '\uFEFF'
    ) {
      index += 1
      continue
    }
    if (ch === '/' && source[index + 1] === '/') {
      const nl = source.indexOf('\n', index + 2)
      index = nl === -1 ? len : nl + 1
      continue
    }
    if (ch === '/' && source[index + 1] === '*') {
      index = skipBlockComment(source, index)
      continue
    }
    break
  }
  return index
}

function skipLeadingDirectives(source: string, start: number): number {
  let pos = skipLeadingWhitespaceAndComments(source, start)
  while (pos < source.length && (source[pos] === "'" || source[pos] === '"')) {
    const quote = source[pos]!
    const end = source.indexOf(quote, pos + 1)
    const nl = source.indexOf('\n', pos + 1)
    if (end === -1 || (nl !== -1 && nl < end)) {
      break
    }
    pos = skipLeadingWhitespaceAndComments(source, end + 1)
    if (source[pos] === ';') {
      pos = skipLeadingWhitespaceAndComments(source, pos + 1)
    }
  }
  return pos
}

export function isPureBarrelSource(source: string): boolean {
  if (!source.includes('export') || !source.includes('from')) {
    return false
  }
  let pos = 0
  if (source.startsWith('#!')) {
    const nl = source.indexOf('\n')
    pos = nl === -1 ? source.length : nl + 1
  }
  pos = skipLeadingDirectives(source, pos)
  if (!source.startsWith('export', pos)) {
    return false
  }
  let afterExport = skipLeadingWhitespaceAndComments(source, pos + 6)
  if (afterExport === pos + 6) {
    return false
  }
  if (source.startsWith('type', afterExport)) {
    const afterType = skipLeadingWhitespaceAndComments(source, afterExport + 4)
    if (afterType > afterExport + 4) {
      afterExport = afterType
    }
  }
  const nextChar = source[afterExport]
  if (nextChar !== '*' && nextChar !== '{') {
    return false
  }
  let rest = stripComments(source.slice(pos)).trimStart()
  let reexportCount = 0
  while (rest.length > 0) {
    const match = REEXPORT_STMT_RE.exec(rest)
    if (!match) {
      return false
    }
    reexportCount += 1
    rest = rest.slice(match[0].length).trimStart()
  }
  return reexportCount > 0
}

function firstExportLine(source: string): number {
  const lines = source.split('\n')
  for (let i = 0, { length } = lines; i < length; i += 1) {
    if (/^\s*export\b/u.test(lines[i]!)) {
      return i + 1
    }
  }
  return 1
}

function collectManifestTargets(
  relDir: string,
  value: unknown,
  out: Set<string>,
): void {
  if (typeof value === 'string') {
    const joined = toPosix(path.posix.normalize(path.posix.join(relDir, value)))
    out.add(joined)
    if (joined.includes('/dist/')) {
      for (const candidate of [
        joined.replace('/dist/', '/'),
        joined.replace('/dist/', '/src/'),
      ]) {
        out.add(candidate)
        out.add(candidate.replace(/\.[cm]?js$/u, '.mts'))
        out.add(candidate.replace(/\.[cm]?js$/u, '.ts'))
      }
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectManifestTargets(relDir, item, out)
    }
    return
  }
  if (value && typeof value === 'object') {
    for (const nested of Object.values(value)) {
      collectManifestTargets(relDir, nested, out)
    }
  }
}

export function collectPackageEntrypoints(
  rootDir: string,
  manifestRelPaths: readonly string[],
): Set<string> {
  const entrypoints = new Set<string>()
  for (const relManifest of manifestRelPaths) {
    try {
      const parsed = JSON.parse(readTextCached(rootDir, relManifest)) as Record<
        string,
        unknown
      >
      const relDir = path.posix.dirname(relManifest)
      for (const key of ['main', 'module', 'types', 'bin', 'exports']) {
        collectManifestTargets(relDir, parsed[key], entrypoints)
      }
    } catch {
      // Malformed package.json is handled by json-integrity checks.
    }
  }
  return entrypoints
}

export function isAllowedBarrelRelPath(
  relPath: string,
  packageEntrypoints: ReadonlySet<string>,
): boolean {
  const normalized = toPosix(relPath)
  if (DECLARATION_FILE_RE.test(normalized)) {
    return true
  }
  if (PACKAGE_ROOT_ENTRY_RE.test(normalized)) {
    return true
  }
  if (ALLOWED_FACADE_PATHS.has(normalized)) {
    return true
  }
  for (const prefix of PASTA_FACADE_PREFIXES) {
    if (normalized.startsWith(prefix)) {
      return true
    }
  }
  return packageEntrypoints.has(normalized)
}

export function checkBarrelFileText(
  relPath: string,
  text: string,
  packageEntrypoints: ReadonlySet<string> = new Set(),
): BarrelFileViolation[] {
  if (isAllowedBarrelRelPath(relPath, packageEntrypoints)) {
    return []
  }
  if (!isPureBarrelSource(text)) {
    return []
  }
  return [
    {
      file: toPosix(relPath),
      line: firstExportLine(text),
      rule: 'no-barrel-file',
      message:
        'Avoid internal barrel files that only re-export from other modules; import leaf modules directly (or name CLI entrypoints `run.mts`).',
    },
  ]
}

function isCandidateSourceFile(rel: string): boolean {
  if (!SOURCE_EXT_RE.test(rel)) {
    return false
  }
  if (DECLARATION_FILE_RE.test(rel) || TEST_FILE_RE.test(rel)) {
    return false
  }
  if (
    rel.includes('/dist/') ||
    rel.includes('/build/') ||
    rel.includes('/node_modules/')
  ) {
    return false
  }
  return true
}

function collectBarrelScanInputs(
  rootDir: string,
  relRoots: readonly string[],
  hasIndex: boolean,
): { sourceFiles: string[]; manifests: string[] } {
  const sourceFiles: string[] = []
  const manifests: string[] = []
  if (existsSync(path.join(rootDir, 'package.json'))) {
    manifests.push('package.json')
  }
  for (const relRoot of relRoots) {
    const absRoot = path.resolve(rootDir, relRoot)
    if (!hasIndex && !existsSync(absRoot)) {
      continue
    }
    collectFiles(rootDir, absRoot, isCandidateSourceFile, sourceFiles, true)
    collectFiles(
      rootDir,
      absRoot,
      rel =>
        path.posix.basename(rel) === 'package.json' &&
        !rel.includes('/node_modules/'),
      manifests,
      true,
    )
  }
  return {
    sourceFiles: [
      ...new Set(hasIndex ? sourceFiles : sourceFiles.map(toPosix)),
    ].toSorted(),
    manifests: [
      ...new Set(hasIndex ? manifests : manifests.map(toPosix)),
    ].toSorted(),
  }
}

export function checkNoBarrelFiles(
  rootDir = REPO_ROOT,
  relRoots: readonly string[] = [
    'src',
    'scripts',
    'packages',
    '.vowen/scripts',
  ],
): BarrelFileSummary {
  const index = getActiveRepoFileIndex(rootDir)
  const { sourceFiles, manifests } = collectBarrelScanInputs(
    rootDir,
    relRoots,
    Boolean(index),
  )
  let packageEntrypoints: Set<string> | undefined
  const cleanScope = openCleanBlobScope(rootDir, index, 'no-barrel-files')
  const violations: BarrelFileViolation[] = []
  for (const relFile of sourceFiles) {
    if (cleanScope?.isClean(relFile)) {
      continue
    }
    packageEntrypoints ??= collectPackageEntrypoints(rootDir, manifests)
    if (isAllowedBarrelRelPath(relFile, packageEntrypoints)) {
      continue
    }
    const hits = checkBarrelFileText(
      relFile,
      readTextCached(rootDir, relFile),
      packageEntrypoints,
    )
    if (hits.length === 0) {
      cleanScope?.markClean(relFile)
    } else {
      violations.push(...hits)
    }
  }
  cleanScope?.flush()
  return {
    ok: violations.length === 0,
    scannedFiles: sourceFiles.length,
    violations,
  }
}

export function runCheckNoBarrelFilesCli(
  args: readonly string[],
  rootDir = REPO_ROOT,
): number {
  const summary = checkNoBarrelFiles(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.ok) {
    console.log(
      `No internal barrel files found (${summary.scannedFiles} source files checked).`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`FAIL [${v.rule}] ${v.file}:${v.line}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'Forbid internal barrel files that only re-export from other modules across src/, scripts/, packages/, and .vowen/scripts/',
  help: 'Usage: node check-no-barrel-files.mts [--json]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => runCheckNoBarrelFilesCli(process.argv.slice(2)), SCRIPT_META)
}
