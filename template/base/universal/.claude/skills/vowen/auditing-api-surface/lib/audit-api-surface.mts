import path from 'node:path'
import process from 'node:process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

import { getDefaultLogger } from '../../_shared/scripts/runtime.mts'
import { isSpawnError } from '../../_shared/scripts/errors.mts'
import { naturalCompare } from '../../_shared/scripts/natural-sort.mts'
import { spawn } from '../../../../../scripts/vowen/process/child-process.mts'

// Canonical keel roster - the single source of truth, owned by the shared
// _shared/scripts/vowen-roster.mts (1 path, 1 reference). Never duplicate it.
import { readRoster } from '../../_shared/scripts/vowen-roster.mts'
import { sharedClaudeReportsPath } from '../../../../../scripts/vowen/paths/util.mts'
import { isMainModule } from '../../../../../scripts/vowen/process/is-main-module.mts'
import { runMain } from '../../../../../scripts/vowen/process/main/run.mts'
import type { ScriptMeta } from '../../../../../scripts/vowen/process/main/run.mts'
import {
  assertSkillRepositoryPath,
  resolveSkillRepositoryRoot,
} from '../../_shared/scripts/repository-paths.mts'
import { readConsumerEvidence } from './evidence.mts'
import type { ConsumerEvidence } from './evidence.mts'

const logger = getDefaultLogger()

export { readRoster }

export type SurfaceClass =
  | 'consumed'
  | 'dead'
  | 'internal-only'
  | 'single-consumer'
  | 'unverifiable'

export type SubpathFinding = {
  readonly subpath: string
  readonly sourceFile: string | undefined
  readonly internalRefs: number
  readonly consumers: readonly string[]
  readonly classification: SurfaceClass
}

export type AuditResult = {
  readonly consumerEvidence: readonly ConsumerEvidence[]
  readonly hostRepo: string
  readonly hostPackage: string
  readonly importPrefixes: readonly string[]
  readonly scannedConsumers: readonly string[]
  readonly unscannedConsumers: readonly string[]
  readonly totalSubpaths: number
  readonly findings: readonly SubpathFinding[]
}

export type CliConfig = {
  readonly emit: 'json' | 'report'
  readonly evidence: string | undefined
}

export function parseArgs(argv: readonly string[]): CliConfig {
  let emit: 'json' | 'report' = 'report'
  let evidence: string | undefined
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') {
      emit = 'json'
    } else if (arg === '--report') {
      emit = 'report'
    } else if (
      arg === '--evidence' &&
      argv[i + 1] &&
      !argv[i + 1]!.startsWith('-')
    ) {
      evidence = argv[i + 1]
      i += 1
    } else {
      throw new TypeError(
        `Audit argument is invalid. Where: ${arg}. Saw an unsupported argument, wanted --json, --report, or --evidence <file>. Fix: run from the repository being audited.`,
      )
    }
  }
  return { emit, evidence }
}

// The two import forms a consumer can use for a keel lib: the package name and
// its `-stable` alias (defined in every consumer's pnpm-workspace.yaml as
// `<name>-stable: npm:<name>@<pinned>`). Both resolve to the same exports, so
// the consumer scan must match either.
export function importPrefixesFor(packageName: string): string[] {
  return [packageName, `${packageName}-stable`]
}

// Every subpath export, paired with its `source` src file. The export map value
// carries `source` (e.g. `./src/ai/discover/run.mts`); a few entries (assets,
// `./package.json`) have no source - those are skipped from the dead-code pass
// but still listed.
export function enumerateSubpaths(
  exportsMap: Record<string, unknown>,
): Array<{ subpath: string; sourceFile: string | undefined }> {
  const out: Array<{ subpath: string; sourceFile: string | undefined }> = []
  const keys = Object.keys(exportsMap)
  for (let i = 0, { length } = keys; i < length; i += 1) {
    const key = keys[i]!
    if (!key.startsWith('./') || key === './package.json') {
      continue
    }
    const value = exportsMap[key]
    let sourceFile: string | undefined
    if (value !== null && typeof value === 'object' && 'source' in value) {
      const src = (value as { source?: unknown | undefined }).source
      if (typeof src === 'string') {
        sourceFile = src
      }
    }
    // `./ai/discover` -> import suffix `ai/discover`.
    out.push({ sourceFile, subpath: key.slice(2) })
  }
  out.sort((a, b) => naturalCompare(a.subpath, b.subpath))
  return out
}

// Count references to a source file from elsewhere in the same repo's `src/`.
// We grep for the file's import stem, its path minus extension, so both
// `./discover` and `../ai/discover/run.mts` style relative imports are caught. The
// source file itself and its co-located test are excluded from the count.
export async function countInternalRefs(
  repoDir: string,
  sourceFile: string | undefined,
): Promise<number> {
  if (!sourceFile) {
    return 0
  }
  // `./src/ai/discover/run.mts` -> stem `discover`. Matching the basename stem is
  // intentionally loose; a positive count means "referenced somewhere", which
  // is all the classification needs. False positives keep an export, which is
  // the safe direction, never auto-deletes.
  const base = path.basename(sourceFile).replace(/\.[cm]?[jt]s$/u, '')
  if (!base) {
    return 0
  }
  const rel = sourceFile.replace(/^\.\//u, '')
  const result = await runRg(
    [
      '--count-matches',
      '--glob',
      '!' + rel,
      '--glob',
      '*.ts',
      '--glob',
      '*.mts',
      '--glob',
      '*.cts',
      `(from|import)\\s+['"][^'"]*/${escapeForRg(base)}(\\.[cm]?[jt]s)?['"]`,
      assertSkillRepositoryPath(repoDir, 'src'),
    ],
    repoDir,
  )
  // --count-matches prints `file:count` per file; sum them.
  let total = 0
  const lines = result.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    const colon = line.lastIndexOf(':')
    if (colon === -1) {
      continue
    }
    const n = Number.parseInt(line.slice(colon + 1), 10)
    if (Number.isFinite(n)) {
      total += n
    }
  }
  return total
}

export function classify(
  internalRefs: number,
  consumers: readonly string[],
  { anyUnscanned }: { anyUnscanned: boolean },
): SurfaceClass {
  if (consumers.length >= 2) {
    return 'consumed'
  }
  if (anyUnscanned) {
    return 'unverifiable'
  }
  if (consumers.length === 1) {
    return 'single-consumer'
  }
  if (internalRefs > 0) {
    return 'internal-only'
  }
  return 'dead'
}

export async function audit(config: CliConfig): Promise<AuditResult> {
  const cfg = { __proto__: null, ...config } as typeof config
  const hostDir = resolveSkillRepositoryRoot('.')
  const pkgPath = assertSkillRepositoryPath(hostDir, 'package.json')
  if (!existsSync(pkgPath)) {
    throw new Error(
      `Package manifest is missing. Where: ${pkgPath}. Saw no package.json, wanted the audited package manifest. Fix: run from the package repository root.`,
    )
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
    name?: string | undefined
    exports?: Record<string, unknown> | undefined
  }
  const hostPackage = pkg.name ?? path.basename(hostDir)
  const exportsMap = pkg.exports ?? {}
  const subpaths = enumerateSubpaths(exportsMap)
  const importPrefixes = importPrefixesFor(hostPackage)

  const roster = readRoster()
  const consumerEvidence = readConsumerEvidence({
    file: cfg.evidence,
    packageName: hostPackage,
    repoRoot: hostDir,
  })
  const evidenceByRepo = new Map(
    consumerEvidence.map(record => [record.repo, record]),
  )
  const hostRepoName = path.basename(hostDir)
  const scannedConsumers: string[] = []
  const unscannedConsumers: string[] = []
  // Map of subpath -> set of consuming repo names.
  const consumerMap = new Map<string, Set<string>>()

  for (const repoName of new Set([...roster, ...evidenceByRepo.keys()])) {
    if (repoName === hostRepoName) {
      continue
    }
    const evidence = evidenceByRepo.get(repoName)
    if (evidence === undefined) {
      unscannedConsumers.push(repoName)
      continue
    }
    scannedConsumers.push(repoName)
    for (const subpath of evidence.subpaths) {
      let set = consumerMap.get(subpath)
      if (!set) {
        set = new Set<string>()
        consumerMap.set(subpath, set)
      }
      set.add(repoName)
    }
  }

  const anyUnscanned = unscannedConsumers.length > 0
  const findings: SubpathFinding[] = []
  for (const { sourceFile, subpath } of subpaths) {
    const consumerSet = consumerMap.get(subpath)
    const consumers = consumerSet
      ? [...consumerSet].toSorted(naturalCompare)
      : []
    const internalRefs = await countInternalRefs(hostDir, sourceFile)
    findings.push({
      classification: classify(internalRefs, consumers, { anyUnscanned }),
      consumers,
      internalRefs,
      sourceFile,
      subpath,
    })
  }

  return {
    consumerEvidence,
    findings,
    hostPackage,
    hostRepo: hostRepoName,
    importPrefixes,
    scannedConsumers: scannedConsumers.toSorted(naturalCompare),
    totalSubpaths: subpaths.length,
    unscannedConsumers: unscannedConsumers.toSorted(naturalCompare),
  }
}

export function renderReport(result: AuditResult): string {
  const order: SurfaceClass[] = [
    'dead',
    'single-consumer',
    'internal-only',
    'unverifiable',
    'consumed',
  ]
  const byClass = new Map<SurfaceClass, SubpathFinding[]>()
  for (const f of result.findings) {
    const list = byClass.get(f.classification) ?? []
    list.push(f)
    byClass.set(f.classification, list)
  }
  const lines: string[] = []
  lines.push(`# API surface audit - ${result.hostPackage}`)
  lines.push('')
  lines.push(
    `This audit reports removal candidates within the recorded scope. Review the evidence before changing public exports.`,
  )
  lines.push('')
  lines.push('## How this was computed')
  lines.push('')
  lines.push(`- Host repo: \`${result.hostRepo}\` (\`${result.hostPackage}\`)`)
  lines.push(
    `- Import forms matched: ${result.importPrefixes.map(p => `\`${p}/<subpath>\``).join(', ')}`,
  )
  lines.push(`- Subpath exports examined: **${result.totalSubpaths}**`)
  lines.push(
    `- Consumer reports supplied (${result.scannedConsumers.length}): ${result.scannedConsumers.map(r => `\`${r}\``).join(', ') || '_none_'}`,
  )
  if (result.unscannedConsumers.length) {
    lines.push(
      `- Consumer repositories without evidence: ${result.unscannedConsumers.map(r => `\`${r}\``).join(', ')}. Findings remain \`unverifiable\` when evidence cannot establish the consumer count.`,
    )
  }
  lines.push('')
  for (const record of result.consumerEvidence) {
    lines.push(`- Consumer revision: ${record.repo} at ${record.revision}.`)
  }
  lines.push('')
  lines.push('## Summary')
  lines.push('')
  lines.push('| Class | Count | Meaning |')
  lines.push('| --- | --- | --- |')
  const meaning: Record<SurfaceClass, string> = {
    consumed: '≥2 external consumers - healthy, keep',
    dead: 'no internal refs, no external consumers, all repos scanned - prune candidate',
    'internal-only': 'used inside the lib but by no other repo',
    'single-consumer':
      'one consumer within the complete audit scope - review ownership',
    unverifiable: 'missing evidence prevents a complete consumer count',
  }
  for (let i = 0, { length } = order; i < length; i += 1) {
    const cls = order[i]!
    const count = byClass.get(cls)?.length ?? 0
    lines.push(`| \`${cls}\` | ${count} | ${meaning[cls]} |`)
  }
  lines.push('')
  for (let i = 0, { length } = order; i < length; i += 1) {
    const cls = order[i]!
    const list = byClass.get(cls)
    if (!list || !list.length) {
      continue
    }
    lines.push(`## \`${cls}\` (${list.length})`)
    lines.push('')
    lines.push('| Subpath | Source | Internal refs | Consumers |')
    lines.push('| --- | --- | --- | --- |')
    for (const f of list) {
      lines.push(
        `| \`${f.subpath}\` | ${f.sourceFile ? `\`${f.sourceFile}\`` : '_(no source)_'} | ${f.internalRefs} | ${f.consumers.map(c => `\`${c}\``).join(', ') || 'none'} |`,
      )
    }
    lines.push('')
  }
  return lines.join('\n')
}

export function writeReport(result: AuditResult, hostDir: string): string {
  const reportDir = sharedClaudeReportsPath(hostDir)
  const reportPath = assertSkillRepositoryPath(
    hostDir,
    path.join(reportDir, 'api-surface-audit.md'),
  )
  mkdirSync(reportDir, { recursive: true })
  writeFileSync(reportPath, renderReport(result), 'utf8')
  return reportPath
}

function escapeForRg(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&')
}

// Run ripgrep, returning stdout. rg exits 1 on "no matches" - that is not an
// error here, so a SpawnError with empty/whitespace stdout resolves to ''.
async function runRg(args: readonly string[], cwd: string): Promise<string> {
  try {
    const result = await spawn('rg', [...args], {
      cwd,
      stdioString: true,
    })
    return String(result.stdout ?? '')
  } catch (e: unknown) {
    if (isSpawnError(e)) {
      const code = (e as { code?: unknown | undefined }).code
      if (code !== 1) {
        throw e
      }
      return String((e as { stdout?: unknown | undefined }).stdout ?? '')
    }
    throw e
  }
}

export async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))
  const result = await audit(options)
  if (options.emit === 'json') {
    logger.log(JSON.stringify(result, undefined, 2))
    return
  }
  const reportPath = writeReport(result, resolveSkillRepositoryRoot('.'))
  const dead = result.findings.filter(f => f.classification === 'dead').length
  const single = result.findings.filter(
    f => f.classification === 'single-consumer',
  ).length
  logger.success(`API surface audit written to ${reportPath}`)
  logger.log(
    `${result.totalSubpaths} subpaths · ${dead} dead · ${single} single-consumer · ${result.scannedConsumers.length} repos scanned`,
  )
  if (result.unscannedConsumers.length) {
    logger.warn(
      `${result.unscannedConsumers.length} roster repositories lack evidence. Their unused-export findings are unverifiable.`,
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'Audit current repository exports with captured consumer evidence.',
  help: 'Usage: node .claude/skills/vowen/auditing-api-surface/lib/audit-api-surface.mts [--report|--json] [--evidence <file>]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  void runMain(main, SCRIPT_META)
}
