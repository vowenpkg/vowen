#!/usr/bin/env node
/**
 * @file Checks test directories against first-party imports. --paths enforces
 *   source ownership and full relative paths for src and script subjects.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { globSync } from './shared/utils.mts'
import { debugNs } from './debug.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { parseSync } from 'rolldown/utils'

import { REPO_ROOT } from '../paths.mts'
import { normalizePath } from './shared/paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import {
  classifyTestPath,
  normalizeTestSourcePath,
  summarizeTestPaths,
} from '../naming/test-path.mts'
import type {
  TestPathClassification,
  TestPathSummary,
} from '../naming/test-path.mts'

const logger = getScriptLogger()

// Category path segments whose tests never need to mirror a single source.
const EXEMPT_SEGMENTS = new Set(['e2e', 'integration'])

const SOURCE_ROOTS = [
  'src',
  'scripts',
  'tools',
  '.claude',
  '.config',
  '.git-hooks',
]

export interface TestClassification {
  kind: 'conforming' | 'exempt' | 'rename' | 'split'
  // For 'rename': the basename the test SHOULD carry. For 'split': the sources.
  detail?: string | undefined
  sources: string[]
}

// Strip a `.test` / `.spec` + extension tail to the mirrored basename.
function testBasename(testPath: string): string {
  return path.posix
    .basename(normalizePath(testPath))
    .replace(/\.(?:spec|test)\.[cm]?[jt]sx?$/, '')
}

// True when the test lives under an exempt category segment.
function isExemptLocation(relTestPath: string): boolean {
  return normalizePath(relTestPath)
    .split('/')
    .some(seg => EXEMPT_SEGMENTS.has(seg))
}

// True when the test's first line waives this check for the whole file.
// Used for residual tests whose only import is a broadly-shared util and where
// a rename to the util's basename would be a false mirror (the test exercises a
// feature, not the util itself). The reason is required and logged when `--strict`.
//
// The file-level `oxlint-disable` form, not `-disable-next-line`: the waiver
// covers the file's NAME, so pointing it at the line below would say something
// the check never asks about.
export function hasMirrorExemptMarker(content: string): boolean {
  const firstLine = content.split(/\r?\n/)[0] ?? ''
  return /^\/\/\s*oxlint-disable\s+socket\/tests-are-mirror-named\s+--\s+\S/.test(
    firstLine,
  )
}

interface ImportNode {
  [key: string]: unknown
  type: string
  source?: ImportNode | undefined
  value?: unknown | undefined
  importKind?: string | undefined
  exportKind?: string | undefined
  callee?: ImportNode | undefined
  object?: ImportNode | undefined
  property?: ImportNode | undefined
  name?: string | undefined
  arguments?: ImportNode[] | undefined
  specifiers?: ImportNode[] | undefined
}

function mockImportTarget(node: ImportNode): ImportNode | undefined {
  const callee = node.callee
  if (
    node.type === 'CallExpression' &&
    callee?.type === 'MemberExpression' &&
    callee.object?.name === 'vi' &&
    ['doMock', 'doUnmock', 'mock', 'unmock'].includes(
      callee.property?.name ?? '',
    )
  ) {
    return node.arguments?.[0]
  }
  return undefined
}

function runtimeImportSource(node: ImportNode): string | undefined {
  if (
    [
      'ImportDeclaration',
      'ImportExpression',
      'ExportNamedDeclaration',
      'ExportAllDeclaration',
    ].includes(node.type) &&
    node.importKind !== 'type' &&
    node.exportKind !== 'type' &&
    !(
      node.specifiers?.length &&
      node.specifiers.every(
        specifier =>
          specifier.importKind === 'type' || specifier.exportKind === 'type',
      )
    ) &&
    typeof node.source?.value === 'string'
  ) {
    return node.source.value
  }
  return undefined
}

function walkProgramForSpecifiers(program: unknown): string[] {
  const pending: unknown[] = [program]
  const mockTargets = new Set<unknown>()
  const specifiers: string[] = []
  while (pending.length) {
    const value = pending.pop()
    if (value === null || typeof value !== 'object' || mockTargets.has(value)) {
      continue
    }
    const node = value as ImportNode
    mockTargets.add(mockImportTarget(node))
    const source = runtimeImportSource(node)
    if (source !== undefined) {
      specifiers.push(source)
    }
    const children = Object.values(node)
    for (let i = 0, { length } = children; i < length; i += 1) {
      const child = children[i]
      if (Array.isArray(child)) {
        pending.push(...child)
      } else if (child !== null && typeof child === 'object') {
        pending.push(child)
      }
    }
  }
  return specifiers.toReversed()
}

function collectStaticModuleSpecifiers(
  mod: ReturnType<typeof parseSync>['module'],
  specifiers: string[],
): void {
  for (let i = 0, { length } = mod.staticImports; i < length; i += 1) {
    const imp = mod.staticImports[i]!
    if (imp.entries.length === 0 || imp.entries.some(entry => !entry.isType)) {
      specifiers.push(imp.moduleRequest.value)
    }
  }
  for (let i = 0, { length } = mod.staticExports; i < length; i += 1) {
    const exp = mod.staticExports[i]!
    for (
      let j = 0, { length: entryCount } = exp.entries;
      j < entryCount;
      j += 1
    ) {
      const entry = exp.entries[j]!
      if (!entry.isType && entry.moduleRequest) {
        specifiers.push(entry.moduleRequest.value)
      }
    }
  }
}

function extractDynamicImportLiteral(
  content: string,
  start: number,
  end: number,
): string | null | undefined {
  const raw = content.slice(start, end).trim()
  if (raw.length < 2) {
    return undefined
  }
  const quote = raw[0]
  if ((quote !== "'" && quote !== '"') || raw[raw.length - 1] !== quote) {
    return undefined
  }
  const inner = raw.slice(1, -1)
  if (inner.includes('\\') || inner.includes(quote)) {
    return null
  }
  return inner
}

function runtimeImportSpecifiers(content: string): string[] {
  let parsed = parseSync('test.mts', content)
  if (parsed.errors.length) {
    parsed = parseSync('test.tsx', content)
  }
  if (parsed.errors.length) {
    throw new SyntaxError(
      'Cannot inspect imports in invalid test source. Fix its syntax before checking test names.',
    )
  }
  const mod = parsed.module
  if (mod.dynamicImports.length > 0 && content.includes('vi.')) {
    return walkProgramForSpecifiers(parsed.program)
  }
  const specifiers: string[] = []
  collectStaticModuleSpecifiers(mod, specifiers)
  for (let i = 0, { length } = mod.dynamicImports; i < length; i += 1) {
    const { moduleRequest } = mod.dynamicImports[i]!
    const literal = extractDynamicImportLiteral(
      content,
      moduleRequest.start,
      moduleRequest.end,
    )
    if (literal === null) {
      return walkProgramForSpecifiers(parsed.program)
    }
    if (literal !== undefined) {
      specifiers.push(literal)
    }
  }
  return specifiers
}

/**
 * Resolve a test file's FIRST-party static-import source paths (repo-relative,
 * POSIX). Only imports that resolve to an existing file under a SOURCE_ROOT of
 * this repo count; node_modules, bare specifiers, and sibling-repo paths are
 * dropped. Pure over (content, testPath, repoRoot) so it is unit-testable.
 */
export function firstPartyImports(
  content: string,
  testDir: string,
  repoRoot: string,
): string[] {
  const out = new Set<string>()
  for (const spec of runtimeImportSpecifiers(content)) {
    if (!spec || !spec.startsWith('.')) {
      continue
    }
    const resolvedAbs = path.resolve(
      normalizePath(testDir),
      normalizePath(spec),
    )
    const rel = normalizePath(
      path.relative(normalizePath(repoRoot), resolvedAbs),
    )
    if (rel.startsWith('..')) {
      continue
    }
    const sourcePath = normalizeTestSourcePath(rel)
    const first = normalizePath(sourcePath).split('/')[0]
    if (!SOURCE_ROOTS.includes(first ?? '')) {
      continue
    }
    out.add(rel)
  }
  return [...out]
}

/**
 * Whether `basename` is a blessed off-mirror name for one of `sources`:
 * `<dir>` for a `<dir>/index.mts` (a hook / lint-rule whose unit IS its
 * directory). The check-by-name and shard blessings are handled separately
 * (they key off file existence / a prefix, not the import list).
 */
export function isBlessedVariant(basename: string, sources: string[]): boolean {
  for (let i = 0, { length } = sources; i < length; i += 1) {
    const src = sources[i]!
    const parts = normalizePath(src).split('/')
    const srcBase = path.posix
      .basename(normalizePath(src))
      .replace(/\.[cm]?[jt]sx?$/, '')
    const parent = parts[parts.length - 2] ?? ''
    const grandparent = parts[parts.length - 3] ?? ''
    if (
      (srcBase === 'index' ||
        (srcBase === 'install' && normalizePath(src).includes('/hooks/'))) &&
      matchesShard(basename, [parent, grandparent])
    ) {
      return true
    }
  }
  return false
}

// Blessed: `check-<name>.test.mts` conforms whenever a `check/<name>.mts`
// enforcer EXISTS (the test targets the check by its name; it often imports the
// lib the check delegates to, not the check script itself — so key off the file,
// not the import list).
export function isCheckByName(basename: string, repoRoot: string): boolean {
  const m = /^check-(.+)$/.exec(basename)
  if (!m) {
    return false
  }
  const name = m[1]!
  return ['.vowen/scripts/check', 'scripts/repo/check'].some(dir =>
    existsSync(path.join(repoRoot, dir, `${name}.mts`)),
  )
}

// Blessed: a shard test `<srcBase>-<aspect>.test.mts` (or the bare
// `<srcBase>.test.mts`) for a source it imports — several focused test files
// deliberately splitting one large source (e.g. cover-thresholds, cover-discovery
// for cover/run.mts) each stay grouped under the source's basename prefix.
export function matchesShard(
  basename: string,
  sourceBasenames: string[],
): boolean {
  return sourceBasenames.some(
    sb => basename === sb || basename.startsWith(`${sb}-`),
  )
}

function directCheckMirror(
  testPath: string,
  source: string,
): string | undefined {
  const unitRoot = /^(test(?:\/[^/]+)?\/unit)\//.exec(
    normalizePath(testPath),
  )?.[1]
  // Match a vowen or repo check and keep its nested path without the JS/TS extension.
  const checkPath = /^scripts\/(?:vowen|repo)\/check\/(.+)\.[cm]?[jt]sx?$/.exec(
    normalizeTestSourcePath(source),
  )?.[1]
  if (unitRoot === undefined || checkPath === undefined) {
    return undefined
  }
  const base = testBasename(testPath)
  const stem = path.basename(checkPath)
  let mirrorBase = stem
  if (matchesShard(base, [stem])) {
    mirrorBase = base
  } else if (
    base.startsWith('check-') &&
    matchesShard(base.slice('check-'.length), [stem])
  ) {
    mirrorBase = base.slice('check-'.length)
  }
  const suffix = path.basename(testPath).slice(base.length)
  return normalizePath(
    path.join(unitRoot, 'check', path.dirname(checkPath), mirrorBase + suffix),
  )
}

/**
 * Classify one test file against the mirror convention. Pure over the resolved
 * import list so the rule is unit-tested without a filesystem.
 */
export function classifyTest(
  relTestPath: string,
  sources: string[],
  repoRoot: string,
): TestClassification {
  if (isExemptLocation(relTestPath) || sources.length === 0) {
    return { kind: 'exempt', sources }
  }
  const testPath = normalizePath(relTestPath)
  const placement = classifyTestPath({ testPath, sources })
  if (placement.subjectSources.length > 0) {
    if (placement.kind === 'conforming') {
      return { kind: 'conforming', sources }
    }
    return {
      kind: placement.kind === 'move' ? 'rename' : 'split',
      detail: placement.expectedPaths.join(', '),
      sources,
    }
  }
  const mirror =
    sources.length === 1 ? directCheckMirror(testPath, sources[0]!) : undefined
  if (mirror !== undefined) {
    return mirror === testPath
      ? { kind: 'conforming', sources }
      : { kind: 'rename', detail: `${testPath} → ${mirror}`, sources }
  }
  const base = testBasename(testPath)
  const baseNames = sources.map(s =>
    path.posix.basename(normalizePath(s)).replace(/\.[cm]?[jt]sx?$/, ''),
  )
  // Conforming when the test mirrors a source it imports (bare basename OR a
  // `<base>-<aspect>` shard), is a hook/rule dir unit, or is a check-by-name
  // enforcer test. Incidental helper/type imports don't disqualify it.
  if (
    matchesShard(base, baseNames) ||
    (base.startsWith('check-') &&
      matchesShard(
        base.slice('check-'.length),
        sources
          .filter(source => normalizePath(source).includes('/check/'))
          .map(source =>
            path.posix
              .basename(normalizePath(source))
              .replace(/\.[cm]?[jt]sx?$/, ''),
          ),
      )) ||
    isBlessedVariant(base, sources) ||
    isCheckByName(base, repoRoot)
  ) {
    return { kind: 'conforming', sources }
  }
  // No mirror match: a single import is a rename to that source; two-plus with
  // no clear primary genuinely covers multiple units and must split.
  if (sources.length === 1) {
    return { kind: 'rename', detail: `${base} → ${baseNames[0]}`, sources }
  }
  return { kind: 'split', detail: sources.join(', '), sources }
}

interface Violation {
  kind: 'rename' | 'split'
  testPath: string
  detail: string
}

export interface TestMirrorScan {
  violations: Violation[]
  paths: TestPathClassification[]
  summary: TestPathSummary
}

export function scanTestMirrors(
  repoRoot: string,
  options?: { enforcePaths?: boolean | undefined } | undefined,
): TestMirrorScan {
  const opts = { __proto__: null, ...options } as typeof options
  const testFiles = globSync(
    ['test/**/*.{test,spec}.{mts,ts,mjs,cjs,js,tsx,jsx}'],
    {
      cwd: repoRoot,
      absolute: false,
      ignore: ['**/node_modules/**', '**/fixtures/**'],
    },
  )
  const violations: Violation[] = []
  const paths: TestPathClassification[] = []
  const sortedTests = testFiles.toSorted()
  for (let i = 0, { length } = sortedTests; i < length; i += 1) {
    const rel = sortedTests[i]!
    const abs = path.join(repoRoot, rel)
    let content = ''
    try {
      content = readFileSync(abs, 'utf8')
    } catch {
      continue
    }
    const exempt = hasMirrorExemptMarker(content)
    const sources =
      exempt && !opts?.enforcePaths
        ? []
        : firstPartyImports(content, path.dirname(abs), repoRoot)
    paths.push(classifyTestPath({ testPath: rel, sources }))
    if (exempt) {
      continue
    }
    const c = classifyTest(rel, sources, repoRoot)
    if (c.kind === 'rename' || c.kind === 'split') {
      violations.push({ kind: c.kind, testPath: rel, detail: c.detail ?? '' })
    }
  }
  return { violations, paths, summary: summarizeTestPaths(paths) }
}

export function scanRepo(repoRoot: string): Violation[] {
  return scanTestMirrors(repoRoot).violations
}

const BASELINE_PATH = '.config/repo/tests-mirror-baseline.json'

export function collectTestMirrorViolations(repoRoot: string): Violation[] {
  const baseline = readBaseline(repoRoot)
  return scanRepo(repoRoot).filter(
    violation => !baseline.has(violation.testPath),
  )
}

function readBaseline(repoRoot = REPO_ROOT): Set<string> {
  try {
    const parsed = JSON.parse(
      readFileSync(path.join(repoRoot, BASELINE_PATH), 'utf8'),
    ) as string[]
    return new Set(Array.isArray(parsed) ? parsed : [])
  } catch {
    return new Set()
  }
}

function reportViolations(violations: Violation[]): number {
  const strict = process.argv.includes('--strict')
  const quiet = process.argv.includes('--quiet')
  const update = process.argv.includes('--update')
  if (update) {
    writeThroughMirrorLock(
      BASELINE_PATH,
      `${JSON.stringify(violations.map(v => v.testPath).toSorted(), null, 2)}\n`,
    )
    debugNs(
      'vowen:check',
      `[tests-are-mirror-named] baseline updated — ${violations.length} legacy test(s) grandfathered.`,
    )
    return 0
  }
  const baseline = readBaseline()
  const stale = [...baseline].filter(
    p => !violations.some(v => v.testPath === p),
  )
  if (stale.length && !quiet) {
    logger.warn(
      `[tests-are-mirror-named] ${stale.length} stale baseline entr(ies) — now conforming or removed; run --update to ratchet DOWN.`,
    )
  }
  violations = violations.filter(v => !baseline.has(v.testPath))
  if (!violations.length) {
    if (!quiet) {
      debugNs(
        'vowen:check',
        '[tests-are-mirror-named] every unit test mirrors its source.',
      )
    }
    return 0
  }
  const renames = violations.filter(v => v.kind === 'rename')
  const splits = violations.filter(v => v.kind === 'split')
  const report = strict ? logger.fail.bind(logger) : logger.warn.bind(logger)
  report(
    `[tests-are-mirror-named] ${violations.length} test file(s) off-convention (${renames.length} rename, ${splits.length} split):`,
  )
  logger.group()
  for (let i = 0, { length } = violations; i < length; i += 1) {
    const v = violations[i]!
    report(`${v.kind}: ${v.testPath}  (${v.detail})`)
  }
  logger.groupEnd()
  logger.log(
    'Mirror source directories under test/<owner>/<tier>/. Keep a descriptive test filename; matching the source filename is optional.',
  )
  if (strict) {
    process.exitCode = 1
    return 1
  }
  return 0
}

export function main(): { exitCode: number; data: TestMirrorScan } {
  const enforcePaths = process.argv.includes('--paths')
  const data = scanTestMirrors(REPO_ROOT, { enforcePaths })
  if (enforcePaths) {
    if (process.argv.includes('--update')) {
      throw new Error(
        'Cannot update a test-path baseline. Where: --paths --update. Wanted: full-path enforcement without a baseline. Fix: remove --update.',
      )
    }
    const failures = data.summary.applicable - data.summary.conforming
    if (failures && !process.argv.includes('--quiet')) {
      logger.fail(
        `Test path policy failed for ${failures} suites. Where: test/. Wanted: source ownership, tier, and full relative path. Fix: inspect --paths --json and resolve each reported path or subject.`,
      )
    }
    return { exitCode: failures ? 1 : 0, data }
  }
  return { exitCode: reportViolations(data.violations), data }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks source directory placement with flexible test filenames',
  help: `Usage: node .vowen/scripts/check/tests-are-mirror-named.mts [flags]
  A direct src import maps to test/repo/<tier>/<source directory>/<test filename>.
  A script import maps to test/<owner>/<tier>/<source directory>/<test filename>.
  --strict  fail (exit 1) on violations not in the baseline
  --update  rewrite the baseline down as legacy tests conform
  --paths   enforce full src and script paths across unit, integration, and e2e
  --json    include proposed ownership and path classifications
  --quiet   suppress the success message`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
