#!/usr/bin/env node
/*
 * @file Audit every CLI script declaring a `SCRIPT_META` `help:` string
 *   under `template/base/universal/scripts` and `scripts/repo` for flags
 *
 *   with no real keel caller. A real caller is another script, a hook,
 *   a workflow YAML, a package.json script body, or a fenced doc block.
 *
 *   Prose mentions and the defining script's own unit tests do NOT count.
 *   Flags documented under `docs/vowen/agents.md` or `docs/repo/agents.md`
 *
 *   as a manual path are EXEMPT. A `manual-flag: --<name>` comment in the
 *   defining script also exempts the flag.
 *
 *   Keel-only: exits 0 with a skip message on member checkouts.
 *
 *   Exit: 0 — pass, skipped, or report-only; 1 — one or more unused flags found in strict mode.
 *
 *   Usage: node scripts/vowen/check/declared-flags-have-callers.mts [--quiet] [--json]
 *          node scripts/vowen/check/declared-flags-have-callers.mts --self-test
 */

import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'
import { parse as parseYaml } from 'yaml'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { splitLines } from '../strings/lines.mts'
import { REPO_ROOT } from '../paths.mts'
import {
  sharedClaudeHooksKeelPath,
  sharedDocsKeelAgentsMdPath,
  sharedGithubWorkflowsPath,
  sharedTemplateBasePath,
} from '../paths/util.mts'
import {
  buildInvocationMatcher,
  invocationEvidenceHasFlag,
  invocationMatcherHasFlag,
  invocationMatcherHasInvocation,
  shellInvocationEvidence,
  sourceInvocationEvidence,
} from './_shared/ast/util.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type {
  InvocationEvidence,
  InvocationMatcher,
} from './_shared/ast/util.mts'

const logger = getScriptLogger()

// Report-only until the pre-existing backlog clears, mirroring
// external-refs-carry-sha-and-label. Flip to 'strict' once it is empty.
const MODE: 'report' | 'strict' = 'report'

export const UNIVERSAL_FLAGS: readonly string[] = [
  '--all',
  '--debug',
  '--describe',
  '--fix',
  '--help',
  '--json',
  '--quiet',
  '--self-test',
  '--verbose',
]

export interface FlagFinding {
  readonly script: string
  readonly flag: string
}

export interface ExemptionResult {
  readonly script: string
  readonly flag: string
  readonly reason: 'doc' | 'annotation'
  readonly source: string
}

export interface AuditResult {
  readonly ok: boolean
  readonly mode: 'report' | 'strict'
  readonly findings: FlagFinding[]
  readonly exempt: ExemptionResult[]
}

export interface CorpusEntry {
  readonly path: string
  readonly content: string
  readonly kind: 'script' | 'hook' | 'workflow' | 'doc' | 'pkg'
  readonly evidence?: readonly InvocationEvidence[] | undefined
}

interface FlagExemptionCorpusEntry {
  readonly content: string
  readonly path: string
}

interface PackageScriptEvidence {
  readonly evidence: readonly InvocationEvidence[]
  readonly name: string
}

export function extractHelpString(source: string): string | undefined {
  const metaIdx = source.indexOf('SCRIPT_META')
  if (metaIdx === -1) {
    return undefined
  }
  const helpIdx = source.indexOf('help:', metaIdx)
  if (helpIdx === -1) {
    return undefined
  }
  const afterHelp = source.slice(helpIdx + 5).trimStart()
  const firstChar = afterHelp[0]
  if (firstChar === '`') {
    const end = afterHelp.indexOf('`', 1)
    return end === -1 ? undefined : afterHelp.slice(1, end)
  }
  if (firstChar === "'" || firstChar === '"') {
    const end = afterHelp.indexOf(firstChar, 1)
    return end === -1 ? undefined : afterHelp.slice(1, end)
  }
  return undefined
}

export function extractDeclaredFlags(helpString: string): string[] {
  const raw = [...helpString.matchAll(/--[a-z][a-z0-9-]*/g)].map(m => m[0]!)
  const seen = new Set<string>()
  const result: string[] = []
  for (let i = 0, { length } = raw; i < length; i += 1) {
    const flag = raw[i]!
    if (!UNIVERSAL_FLAGS.includes(flag) && !seen.has(flag)) {
      seen.add(flag)
      result.push(flag)
    }
  }
  return result
}

export function hasMainModuleGuard(source: string): boolean {
  // oxlint-disable-next-line keel/no-source-sniffing -- text-scans scripts
  return source.includes('isMainModule')
}

export function hasAnnotation(
  source: string,
  flag: string,
): string | undefined {
  const marker = `manual-flag: ${flag}`
  const idx = source.indexOf(marker)
  if (idx === -1) {
    return undefined
  }
  return marker
}

export function buildInvocationNames(
  scriptRelPath: string,
  pkgScripts: Record<string, string>,
): string[] {
  const packageEvidence = Object.entries(pkgScripts).map(([name, body]) => ({
    __proto__: null,
    evidence: shellInvocationEvidence(body),
    name,
  }))
  return buildInvocationNamesFromEvidence(scriptRelPath, packageEvidence)
}

function buildInvocationNamesFromEvidence(
  scriptRelPath: string,
  packageEvidence: readonly PackageScriptEvidence[],
): string[] {
  const names: string[] = [scriptRelPath]

  // If path starts with template prefix, add mirror path and check both
  const mirrorPath = scriptRelPath.startsWith('template/base/universal/')
    ? scriptRelPath.slice('template/base/universal/'.length)
    : undefined
  if (mirrorPath !== undefined) {
    names.push(mirrorPath)
  }

  // Collect all paths to check in package.json scripts
  const pathsToCheck = [scriptRelPath]
  if (mirrorPath !== undefined) {
    pathsToCheck.push(mirrorPath)
  }
  const pathMatchers = pathsToCheck.map(checkPath =>
    buildInvocationMatcher([checkPath]),
  )

  for (const entry of packageEvidence) {
    for (let i = 0, { length } = pathMatchers; i < length; i += 1) {
      if (invocationMatcherHasInvocation(entry.evidence, pathMatchers[i]!)) {
        names.push(`pnpm run ${entry.name}`, `pnpm ${entry.name}`)
        break
      }
    }
  }
  return names
}

function globMtsFiles(dir: string, results: string[] = []): string[] {
  if (!existsSync(dir)) {
    return results
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      globMtsFiles(full, results)
    } else if (entry.name.endsWith('.mts') && !entry.name.endsWith('.d.mts')) {
      results.push(full)
    }
  }
  return results
}

function globMdFiles(dir: string, results: string[] = []): string[] {
  if (!existsSync(dir)) {
    return results
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      globMdFiles(full, results)
    } else if (entry.name.endsWith('.md')) {
      results.push(full)
    }
  }
  return results
}

function globYmlFiles(dir: string, results: string[] = []): string[] {
  if (!existsSync(dir)) {
    return results
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (
      entry.isFile() &&
      (entry.name.endsWith('.yml') || entry.name.endsWith('.yaml'))
    ) {
      results.push(full)
    }
  }
  return results
}

function extractFencedBlocks(mdSource: string): string {
  const blocks: string[] = []
  const lines = splitLines(mdSource)
  let inFence = false
  const buf: string[] = []
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (!inFence && line.trimStart().startsWith('```')) {
      inFence = true
      buf.length = 0
    } else if (inFence && line.trimStart().startsWith('```')) {
      inFence = false
      blocks.push(buf.join('\n'))
    } else if (inFence) {
      buf.push(line)
    }
  }
  return blocks.join('\n')
}

export function extractWorkflowCommands(workflowSource: string): string[] {
  const parsed = parseYaml(workflowSource) as unknown
  const commands: string[] = []
  const pending: unknown[] = [parsed]
  while (pending.length > 0) {
    const value = pending.pop()
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        pending.push(value[i])
      }
      continue
    }
    if (typeof value !== 'object' || value === null) {
      continue
    }
    const entries = Object.entries(value)
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const { 0: key, 1: child } = entries[i]!
      if (key === 'run' && typeof child === 'string') {
        commands.push(child)
      } else {
        pending.push(child)
      }
    }
  }
  return commands
}

function buildCorpusEntry(
  entryPath: string,
  content: string,
  kind: CorpusEntry['kind'],
): CorpusEntry {
  const evidence =
    kind === 'hook' || kind === 'script'
      ? sourceInvocationEvidence(content, { filePath: entryPath })
      : shellInvocationEvidence(content)
  return { path: entryPath, content, kind, evidence }
}

export function buildCorpus(repoRoot: string): CorpusEntry[] {
  const templateBase = sharedTemplateBasePath(repoRoot)
  const entries: CorpusEntry[] = []

  const pkgPath = path.join(repoRoot, 'package.json')
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
        scripts?: Record<string, string> | undefined
      }
      for (const [name, body] of Object.entries(pkg.scripts ?? {})) {
        entries.push(
          buildCorpusEntry(`${pkgPath}#scripts.${name}`, body, 'pkg'),
        )
      }
    } catch {
      // The audit reports flag evidence only when package metadata is readable.
    }
  }

  const scriptDirs = [
    path.join(templateBase, 'scripts'),
    path.join(repoRoot, 'scripts', 'repo'),
  ]
  for (let i = 0, { length } = scriptDirs; i < length; i += 1) {
    for (const f of globMtsFiles(scriptDirs[i]!)) {
      entries.push(buildCorpusEntry(f, readFileSync(f, 'utf8'), 'script'))
    }
  }

  const hookDir = sharedClaudeHooksKeelPath(templateBase)
  for (const f of globMtsFiles(hookDir)) {
    entries.push(buildCorpusEntry(f, readFileSync(f, 'utf8'), 'hook'))
  }

  const wfDirs = [
    sharedGithubWorkflowsPath(repoRoot),
    sharedGithubWorkflowsPath(templateBase),
  ]
  for (let i = 0, { length } = wfDirs; i < length; i += 1) {
    for (const f of globYmlFiles(wfDirs[i]!)) {
      let commands: string[]
      try {
        commands = extractWorkflowCommands(readFileSync(f, 'utf8'))
      } catch {
        commands = []
      }
      for (let j = 0; j < commands.length; j += 1) {
        entries.push(
          buildCorpusEntry(`${f}#run.${j + 1}`, commands[j]!, 'workflow'),
        )
      }
    }
  }

  const docDirs = [path.join(repoRoot, 'docs'), path.join(templateBase, 'docs')]
  for (let i = 0, { length } = docDirs; i < length; i += 1) {
    for (const f of globMdFiles(docDirs[i]!)) {
      const raw = readFileSync(f, 'utf8')
      const fenced = extractFencedBlocks(raw)
      if (fenced) {
        entries.push(buildCorpusEntry(f, fenced, 'doc'))
      }
    }
  }

  return entries
}

function flagWordBoundary(content: string, flag: string): boolean {
  let start = 0
  while (start < content.length) {
    const idx = content.indexOf(flag, start)
    if (idx === -1) {
      return false
    }
    const afterIdx = idx + flag.length
    const next = content[afterIdx]
    if (next === undefined || !/[a-z0-9-]/.test(next)) {
      return true
    }
    start = idx + 1
  }
  return false
}

export function flagInBacktickSpan(content: string, flag: string): boolean {
  let start = 0
  while (start < content.length) {
    const open = content.indexOf('`', start)
    if (open === -1) {
      return false
    }
    const close = content.indexOf('`', open + 1)
    if (close === -1) {
      return false
    }
    const span = content.slice(open + 1, close)
    if (flagWordBoundary(span, flag)) {
      return true
    }
    start = close + 1
  }
  return false
}

function corpusEntryInvocationEvidence(
  entry: CorpusEntry,
): readonly InvocationEvidence[] {
  return (
    entry.evidence ??
    (entry.kind === 'hook' || entry.kind === 'script'
      ? sourceInvocationEvidence(entry.content, { filePath: entry.path })
      : shellInvocationEvidence(entry.content))
  )
}

function corpusInvocationEvidence(
  corpus: readonly CorpusEntry[],
): InvocationEvidence[] {
  const allEvidence: InvocationEvidence[] = []
  for (let i = 0, { length } = corpus; i < length; i += 1) {
    allEvidence.push(...corpusEntryInvocationEvidence(corpus[i]!))
  }
  return allEvidence
}

export function findFlagCallers(
  flagToken: string,
  invocationNames: string[],
  corpus: CorpusEntry[],
): boolean {
  return invocationEvidenceHasFlag(
    corpusInvocationEvidence(corpus),
    invocationNames,
    flagToken,
  )
}

function backtickSpanHasInvocation(
  content: string,
  matcher: InvocationMatcher,
): boolean {
  let start = 0
  while (start < content.length) {
    const open = content.indexOf('`', start)
    if (open === -1) {
      return false
    }
    const close = content.indexOf('`', open + 1)
    if (close === -1) {
      return false
    }
    if (
      invocationMatcherHasInvocation(
        shellInvocationEvidence(content.slice(open + 1, close)),
        matcher,
      )
    ) {
      return true
    }
    start = close + 1
  }
  return false
}

function buildFlagExemptionCorpus(
  repoRoot: string,
): FlagExemptionCorpusEntry[] {
  const templateBase = sharedTemplateBasePath(repoRoot)
  const docDirs = [
    sharedDocsKeelAgentsMdPath(repoRoot),
    path.join(repoRoot, 'docs', 'repo', 'agents.md'),
    sharedDocsKeelAgentsMdPath(templateBase),
    path.join(templateBase, 'docs', 'repo', 'agents.md'),
  ]
  const corpus: FlagExemptionCorpusEntry[] = []
  for (let i = 0, { length } = docDirs; i < length; i += 1) {
    const dir = docDirs[i]!
    if (!existsSync(dir)) {
      continue
    }
    for (const f of globMdFiles(dir)) {
      corpus.push({ content: readFileSync(f, 'utf8'), path: f })
    }
  }
  return corpus
}

function findFlagExemptionInCorpus(
  flagToken: string,
  invocationNames: string[],
  invocationMatcher: InvocationMatcher,
  repoRoot: string,
  corpus: readonly FlagExemptionCorpusEntry[],
): ExemptionResult | undefined {
  for (const entry of corpus) {
    if (!flagInBacktickSpan(entry.content, flagToken)) {
      continue
    }
    if (backtickSpanHasInvocation(entry.content, invocationMatcher)) {
      return {
        script: invocationNames[0]!,
        flag: flagToken,
        reason: 'doc',
        source: path.relative(repoRoot, entry.path),
      }
    }
  }
  return undefined
}

export function findFlagExemption(
  flagToken: string,
  invocationNames: string[],
  repoRoot: string,
): ExemptionResult | undefined {
  return findFlagExemptionInCorpus(
    flagToken,
    invocationNames,
    buildInvocationMatcher(invocationNames),
    repoRoot,
    buildFlagExemptionCorpus(repoRoot),
  )
}

function excludedCorpusEntriesForTarget(config: {
  readonly corpusByPath: ReadonlyMap<string, CorpusEntry>
  readonly stem: string
  readonly targetPath: string
  readonly testCorpus: readonly CorpusEntry[]
}): CorpusEntry[] {
  const excludedEntries: CorpusEntry[] = []
  const targetEntry = config.corpusByPath.get(config.targetPath)
  if (targetEntry !== undefined) {
    excludedEntries.push(targetEntry)
  }
  for (let i = 0, { length } = config.testCorpus; i < length; i += 1) {
    const entry = config.testCorpus[i]!
    const entryStem = path.basename(entry.path, path.extname(entry.path))
    if (entryStem.startsWith(config.stem) && entry.path !== config.targetPath) {
      excludedEntries.push(entry)
    }
  }
  return excludedEntries
}

function buildCallerEvidenceProbe(config: {
  readonly allEvidence: readonly InvocationEvidence[]
  readonly corpus: readonly CorpusEntry[]
  readonly excludedEntries: readonly CorpusEntry[]
  readonly matcher: InvocationMatcher
}): (flag: string) => boolean {
  const excludedPaths = new Set(config.excludedEntries.map(entry => entry.path))
  const excludedEvidence = corpusInvocationEvidence(config.excludedEntries)
  let includedEvidence: InvocationEvidence[] | undefined
  return function callerEvidenceProbe(flag: string): boolean {
    const hasCaller = invocationMatcherHasFlag(
      config.allEvidence,
      config.matcher,
      flag,
    )
    if (
      !hasCaller ||
      !invocationMatcherHasFlag(excludedEvidence, config.matcher, flag)
    ) {
      return hasCaller
    }
    includedEvidence ??= corpusInvocationEvidence(
      config.corpus.filter(entry => !excludedPaths.has(entry.path)),
    )
    return invocationMatcherHasFlag(includedEvidence, config.matcher, flag)
  }
}

export function auditScripts(repoRoot: string): AuditResult {
  const templateBase = sharedTemplateBasePath(repoRoot)
  const templateScripts = path.join(templateBase, 'scripts')
  const repoScripts = path.join(repoRoot, 'scripts', 'repo')

  const pkgPath = path.join(repoRoot, 'package.json')
  let pkgScripts: Record<string, string> = {}
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
        scripts?: Record<string, string> | undefined
      }
      pkgScripts = pkg.scripts ?? {}
    } catch {
      pkgScripts = {}
    }
  }

  const corpus = buildCorpus(repoRoot)
  const allCallerEvidence = corpusInvocationEvidence(corpus)
  const corpusByPath = new Map(corpus.map(entry => [entry.path, entry]))
  const exemptionCorpus = buildFlagExemptionCorpus(repoRoot)
  const packageEvidence = Object.entries(pkgScripts).map(([name, body]) => ({
    __proto__: null,
    evidence: shellInvocationEvidence(body),
    name,
  }))
  const findings: FlagFinding[] = []
  const exempt: ExemptionResult[] = []
  const testDir = path.join(repoRoot, 'test')
  const templateTestDir = path.join(templateBase, 'test')
  const testCorpus = corpus.filter(
    entry =>
      entry.path.startsWith(testDir) || entry.path.startsWith(templateTestDir),
  )

  for (const targetPath of [
    ...globMtsFiles(templateScripts),
    ...globMtsFiles(repoScripts),
  ]) {
    const relPath = path.relative(repoRoot, targetPath)
    if (relPath.split(path.sep).includes('_shared')) {
      continue
    }
    const source = readFileSync(targetPath, 'utf8')
    const helpStr = extractHelpString(source)
    if (!helpStr || !hasMainModuleGuard(source)) {
      continue
    }
    const flags = extractDeclaredFlags(helpStr)
    const invocationNames = buildInvocationNamesFromEvidence(
      relPath,
      packageEvidence,
    )
    const invocationMatcher = buildInvocationMatcher(invocationNames)
    const stem = path.basename(targetPath, '.mts')
    const excludedEntries = excludedCorpusEntriesForTarget({
      corpusByPath,
      stem,
      targetPath,
      testCorpus,
    })
    const hasCaller = buildCallerEvidenceProbe({
      allEvidence: allCallerEvidence,
      corpus,
      excludedEntries,
      matcher: invocationMatcher,
    })

    for (let j = 0, { length: fLen } = flags; j < fLen; j += 1) {
      const flag = flags[j]!

      const annotation = hasAnnotation(source, flag)
      if (annotation !== undefined) {
        exempt.push({
          script: relPath,
          flag,
          reason: 'annotation',
          source: relPath,
        })
        continue
      }

      const docExemption = findFlagExemptionInCorpus(
        flag,
        invocationNames,
        invocationMatcher,
        repoRoot,
        exemptionCorpus,
      )
      if (docExemption !== undefined) {
        exempt.push(docExemption)
        continue
      }

      if (!hasCaller(flag)) {
        findings.push({ script: relPath, flag })
      }
    }
  }

  return { ok: findings.length === 0, mode: MODE, findings, exempt }
}

function writeFlagAuditReport(result: AuditResult): number {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  return Number(MODE === 'strict' && !result.ok)
}

export function main(
  options?:
    | {
        readonly argv?: readonly string[] | undefined
        readonly repoRoot?: string | undefined
      }
    | undefined,
): number {
  const { argv: rawArgv = process.argv.slice(2), repoRoot = REPO_ROOT } = {
    __proto__: null,
    ...options,
  } as NonNullable<typeof options>
  const argv = getScriptArgs({ argv: rawArgv })
  const quiet = argv.includes('--quiet')
  const jsonMode = rawArgv.includes('--json')
  const selfTest = argv.includes('--self-test')

  if (!existsSync(sharedTemplateBasePath(repoRoot))) {
    if (!quiet) {
      logger.log(
        '[declared-flags-have-callers] no template/base/universal — skipping in member checkout.',
      )
    }
    return 0
  }

  if (selfTest) {
    const syntheticHelp =
      'Usage: node scripts/vowen/check/probe.mts [--xyzzy-synthetic-unused]'
    const flags = extractDeclaredFlags(syntheticHelp)
    if (!flags.includes('--xyzzy-synthetic-unused')) {
      logger.error(
        '[declared-flags-have-callers] SELF-TEST FAILED: synthetic flag not extracted.',
      )
      return 1
    }
    const syntheticEntry: CorpusEntry = {
      path: '/synthetic/other.mts',
      content: '// no callers here',
      kind: 'script',
    }
    const hasCaller = findFlagCallers(
      '--xyzzy-synthetic-unused',
      ['scripts/vowen/check/probe.mts'],
      [syntheticEntry],
    )
    if (hasCaller) {
      logger.error(
        '[declared-flags-have-callers] SELF-TEST FAILED: synthetic unused flag wrongly marked as called.',
      )
      return 1
    }
    if (jsonMode) {
      const result: AuditResult = {
        ok: true,
        mode: MODE,
        findings: [],
        exempt: [],
      }
      return writeFlagAuditReport(result)
    }
    debugNs('keel:check', '[declared-flags-have-callers] self-test passed.')
    return 0
  }

  const result = auditScripts(repoRoot)

  if (jsonMode) {
    return writeFlagAuditReport(result)
  }

  if (!result.ok) {
    const isStrict = MODE === 'strict'
    if (isStrict) {
      logger.error(
        `[declared-flags-have-callers] ${result.findings.length} declared flag(s) have no keel caller. Details are available with --json.`,
      )
      return 1
    }
    logger.warn(
      `[declared-flags-have-callers] report-only: ${result.findings.length} declared flag(s) have no keel caller; details are available with --json.`,
    )
    return 0
  }

  return 0
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'checks every declared CLI flag in SCRIPT_META help: strings has at least one real keel caller',
  help: 'Usage: node scripts/vowen/check/declared-flags-have-callers.mts [--quiet] [--json] [--self-test]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
