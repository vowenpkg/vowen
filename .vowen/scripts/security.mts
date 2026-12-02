/*
 * @file Canonical vowen scanning-security runner. Runs three static-analysis
 *   tools the vowen uses for local security checks before push:
 *
 *   1. AgentShield — scans `.claude/` config for prompt-injection, leaked
 *      secrets, and overly-permissive tool permissions.
 *   2. zizmor — static analysis for `.github/` (unpinned actions, secret
 *      exposure, template injection, permission issues).
 *   3. SkillSpector — scans every skill under `.claude/skills/` with static
 *      analysis and OSV.dev dependency lookups. LLM analysis stays disabled.
 *
 *   Missing managed scanners fail with a `pnpm run setup:security-tools` hint.
 *   The `AI-fix [N/M] <file>
 *   (K findings, …)` lines visible during `pnpm run security` are from the
 *   ai-lint-fix pass (vowen/* oxlint rules), not from these scanners.
 *
 *   Default mode: streams each tool's output live, stdio inherit, and exits
 *   non-zero when any tool finds issues.
 *   --json mode: captures each tool's native JSON output where available,
 *   parses to a unified Finding envelope, and writes structured JSON to
 *   stdout. The envelope shape: { findings: Finding[]; byTool:
 *   Record<tool,{code,count}>; skipped: string[] }.
 *
 *   Cross-platform: resolves pinned managed scanners and uses `spawn` for
 *   their asynchronous lifecycle. Wired via `package.json`: "security": "node
 *   .vowen/scripts/security.mts". Byte-identical across every vowen repo.
 *   Sync-scaffolding flags drift.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { which } from './exe/path/which.mts'
import { isWin32 } from './constants/platform.mts'
import { getDefaultLogger } from './logger/default.mts'
import { spawn } from './process/child-process.mts'
import { gte } from './versions/compare.mts'
import { coerceVersion } from './versions/parse.mts'
import { BREW_MIN_VERSION } from '../../packages/ai/catalog/hooks/vowen/shared/brew-supply-chain.mts'
import { vowenEnvRecord } from '../../packages/ai/catalog/hooks/vowen/shared/vowen/env.mts'
import {
  resolveManagedAgentShield,
  resolveManagedSkillSpector,
  resolveManagedZizmor,
} from './setup/security/lib/managed-scanners.mts'
import type { ManagedScannerInvocation } from './setup/security/lib/managed-scanners.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'
import { withFilteredTlsChildEnv } from './process/tls-child-env.mts'
import { REPO_ROOT } from './paths.mts'
import { sharedClaudeSkillsPath } from './paths/util.mts'
import {
  discoverSkillDirectories,
  parseSkillSpectorRuns,
} from './security/skillspector.mts'
import {
  DEFAULT_OSV_TTL_MS,
  isPassingSkillReport,
  planSkillScans,
  readSkillReceipts,
  resolveSkillSpectorConcurrency,
  runWithConcurrency,
  sortSkillDirectoriesBySize,
  writeSkillReceipts,
} from './security/skill-selection.mts'
import { getVowenDlxDir } from './setup/security/lib/local-helpers.mts'
import { SKILLSPECTOR } from './setup/security/lib/tool-config.mts'

import type { ScriptMeta } from './process/main/run.mts'

const logger = getDefaultLogger()

export { parseSkillSpectorRuns }

// ─── Unified finding shape ────────────────────────────────────────────────────

export interface Finding {
  advisoryId?: string | undefined
  file?: string | undefined
  fixedVersions?: string[] | undefined
  formula?: string | undefined
  line?: number | undefined
  message: string
  rule?: string | undefined
  severity?: string | undefined
  summary?: string | undefined
  tool: string
}

export interface BrewVulnsParseResult {
  findings: Finding[]
  malformed: boolean
  skippedFormulae: string[]
}

const BREWFILE_PATH = '.config/repo/Brewfile'

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function brewVulnerabilityFinding(
  value: unknown,
  formula: string,
): Finding | undefined {
  if (value === null || typeof value !== 'object') {
    return undefined
  }
  const vulnerability = value as Record<string, unknown>
  const advisoryId = vulnerability['id']
  const fixedVersions = vulnerability['fixed_versions']
  const severity = vulnerability['severity']
  const summary = vulnerability['summary']
  if (
    typeof advisoryId !== 'string' ||
    !isStringArray(fixedVersions) ||
    typeof severity !== 'string' ||
    typeof summary !== 'string'
  ) {
    return undefined
  }
  return {
    advisoryId,
    file: BREWFILE_PATH,
    fixedVersions,
    formula,
    message: `${summary}${
      fixedVersions.length > 0
        ? `; fixed in ${fixedVersions.join(', ')}`
        : '; no fixed version published'
    }`,
    rule: advisoryId,
    severity,
    summary,
    tool: 'brew-vulns',
  }
}

function brewFormulaFindings(value: unknown): Finding[] | undefined {
  if (value === null || typeof value !== 'object') {
    return undefined
  }
  const finding = value as Record<string, unknown>
  const formula = finding['formula']
  const vulnerabilities = finding['vulnerabilities']
  if (
    typeof formula !== 'string' ||
    !Array.isArray(vulnerabilities) ||
    !Array.isArray(finding['patched'])
  ) {
    return undefined
  }
  const findings = vulnerabilities.map(vulnerability =>
    brewVulnerabilityFinding(vulnerability, formula),
  )
  return findings.includes(undefined) ? undefined : (findings as Finding[])
}

export function parseBrewVulnsJson(json: string): BrewVulnsParseResult {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return { findings: [], malformed: true, skippedFormulae: [] }
  }
  if (raw === null || typeof raw !== 'object') {
    return { findings: [], malformed: true, skippedFormulae: [] }
  }
  const record = raw as Record<string, unknown>
  const rawFindings = record['findings']
  const skippedFormulae = record['skipped_formulae']
  if (!Array.isArray(rawFindings) || !isStringArray(skippedFormulae)) {
    return { findings: [], malformed: true, skippedFormulae: [] }
  }
  const findings: Finding[] = []
  for (const rawFinding of rawFindings) {
    const formulaFindings = brewFormulaFindings(rawFinding)
    if (!formulaFindings) {
      return { findings: [], malformed: true, skippedFormulae }
    }
    findings.push(...formulaFindings)
  }
  return { findings, malformed: false, skippedFormulae }
}

export interface SecurityEnvelope {
  byTool: Record<string, { code: number; count: number }>
  findings: Finding[]
  skipped: string[]
}

// ─── Pure parsers, exported for unit tests ───────────────────────────────────

/**
 * The severity zizmor recorded for one finding, or undefined when the
 * `determinations` object is absent or shaped unexpectedly.
 */
export function readZizmorSeverity(
  entry: Record<string, unknown>,
): string | undefined {
  const det = entry['determinations']
  return typeof det === 'object' &&
    det !== null &&
    typeof (det as Record<string, unknown>)['severity'] === 'string'
    ? ((det as Record<string, unknown>)['severity'] as string)
    : undefined
}

/**
 * The location a zizmor finding should be reported at: its `Primary` location
 * when one is marked, otherwise the first it listed.
 */
export function findPrimaryZizmorLocation(
  entry: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const locations = Array.isArray(entry['locations'])
    ? (entry['locations'] as unknown[])
    : []
  const primary = locations.find(
    (l): l is Record<string, unknown> =>
      typeof l === 'object' &&
      l !== null &&
      typeof (l as Record<string, unknown>)['symbolic'] === 'object' &&
      ((l as Record<string, unknown>)['symbolic'] as Record<string, unknown>)[
        'kind'
      ] === 'Primary',
  )
  return (primary ?? locations[0]) as Record<string, unknown> | undefined
}

/**
 * The file and 1-indexed line a zizmor location points at. The path hides in
 * `symbolic.key.Local.given_path` and the row in
 * `concrete.location.start_point.row`, which zizmor counts from 0.
 */
export function readZizmorFileAndLine(loc: Record<string, unknown>): {
  file: string | undefined
  line: number | undefined
} {
  let file: string | undefined
  let line: number | undefined
  const sym = loc['symbolic'] as Record<string, unknown> | undefined
  const key = sym?.['key'] as Record<string, unknown> | undefined
  const local = key?.['Local'] as Record<string, unknown> | undefined
  if (typeof local?.['given_path'] === 'string') {
    file = local['given_path']
  }
  const concrete = loc['concrete'] as Record<string, unknown> | undefined
  const location = concrete?.['location'] as Record<string, unknown> | undefined
  const start = location?.['start_point'] as Record<string, unknown> | undefined
  if (typeof start?.['row'] === 'number') {
    line = (start['row'] as number) + 1
  }
  return { file, line }
}

/**
 * One zizmor entry as a unified Finding. A finding with no usable location
 * still reports its rule and description.
 */
export function toZizmorFinding(entry: Record<string, unknown>): Finding {
  const ident = typeof entry['ident'] === 'string' ? entry['ident'] : undefined
  const desc =
    typeof entry['desc'] === 'string' ? entry['desc'] : String(ident ?? '')
  const loc = findPrimaryZizmorLocation(entry)
  const { file, line } = loc
    ? readZizmorFileAndLine(loc)
    : { file: undefined, line: undefined }
  return {
    file,
    line,
    message: desc,
    rule: ident,
    severity: readZizmorSeverity(entry),
    tool: 'zizmor',
  }
}

// zizmor --format json emits a JSON array where each element has:
//   ident         — rule identifier (string)
//   desc          — human description (string)
//   determinations.severity — "Low"|"Medium"|"High"|"Informational" (string)
//   locations[]   — each has symbolic.key.Local.given_path (file) and
//                   concrete.location.start_point.row (0-indexed line)
//   ignored       — boolean; skip when true
// A single zizmor finding may have multiple locations; we emit one Finding per
// primary location (kind === "Primary") or fall back to the first location when
// no primary is present.
export function parseZizmorJson(json: string): Finding[] {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return []
  }
  if (!Array.isArray(raw)) {
    return []
  }
  const findings: Finding[] = []
  for (const item of raw) {
    if (
      typeof item !== 'object' ||
      item === null ||
      (item as Record<string, unknown>)['ignored'] === true
    ) {
      continue
    }
    findings.push(toZizmorFinding(item as Record<string, unknown>))
  }
  return findings
}

// agentshield scan text output heuristic (no stable --format json as of the
// vowen-pinned version; a native JSON flag upstream would replace it):
//   Detected: <SEVERITY> — <rule>: <message>  [file:line]
//   or: [<severity>] <file>:<line>: <message>
// Falls back to a raw-line finding when neither pattern matches, so no output
// is ever silently discarded.
//
// UPGRADE PATH: if agentshield adds `--format json`, replace the text
// heuristic with a JSON parse here and update the invocation in
// runAgentshield() accordingly.
export function parseAgentshieldOutput(text: string): Finding[] {
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed['findings'])) {
        const jsonFindings: Finding[] = []
        for (const item of parsed['findings']) {
          if (!item || typeof item !== 'object') {
            continue
          }
          const rec = item as Record<string, unknown>
          const message = rec['message'] ?? rec['title'] ?? rec['description']
          if (typeof message !== 'string' || message.length === 0) {
            continue
          }
          const rule = rec['rule'] ?? rec['id'] ?? rec['ruleId']
          jsonFindings.push({
            file: typeof rec['file'] === 'string' ? rec['file'] : undefined,
            line: typeof rec['line'] === 'number' ? rec['line'] : undefined,
            message,
            rule: typeof rule === 'string' ? rule : undefined,
            severity:
              typeof rec['severity'] === 'string' ? rec['severity'] : undefined,
            tool: 'agentshield',
          })
        }
        return jsonFindings
      }
    } catch {
      // Fall through to text-line parser.
    }
  }
  const findings: Finding[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!.trim()
    if (!line) {
      continue
    }
    // Pattern A: "Detected: HIGH — rule-id: message  file.yml:12"
    const patA =
      /^Detected:\s+(\S+)\s+[—-]\s+(\S+):\s+(.+?)(?:\s{2,}(\S+):(\d+))?$/i
    const mA = line.match(patA)
    if (mA) {
      findings.push({
        file: mA[4],
        line: mA[5] ? Number(mA[5]) : undefined,
        message: (mA[3] ?? '').trim(),
        rule: mA[2],
        severity: mA[1],
        tool: 'agentshield',
      })
      continue
    }
    // Pattern B: "[severity] file:line: message"
    const patB = /^\[(\w+)\]\s+([^:]+):(\d+):\s+(.+)$/
    const mB = line.match(patB)
    if (mB) {
      findings.push({
        file: mB[2],
        line: Number(mB[3]),
        message: (mB[4] ?? '').trim(),
        severity: mB[1],
        tool: 'agentshield',
      })
      continue
    }
    // Fallback: surface the raw line so nothing is silently dropped.
    findings.push({ message: line, tool: 'agentshield' })
  }
  return findings
}

// ─── Tool invocation helpers ──────────────────────────────────────────────────

export interface ToolRun {
  code: number
  rawStdout: string
  stderr: string
  stdout: string
}

async function hasExecutable(name: string): Promise<boolean> {
  return Boolean(await which(name))
}

function capturedOutput(
  value: unknown,
  options?: { capture?: boolean | undefined } | undefined,
): string {
  const opts = { __proto__: null, ...options } as typeof options
  return opts?.capture && typeof value === 'string' ? value : ''
}

function toolRunResult(
  code: unknown,
  stdout: unknown,
  stderr: unknown,
  options?: { capture?: boolean | undefined } | undefined,
): ToolRun {
  const rawStdout = capturedOutput(stdout, options)
  const rawStderr = capturedOutput(stderr, options)
  return {
    code: typeof code === 'number' ? code : 1,
    rawStdout,
    stderr: rawStderr,
    stdout: `${rawStdout}${rawStderr}`,
  }
}

// Run a tool, returning exit code + captured stdout+stderr, capture mode, or
// inheriting stdio, default mode, preserving byte-identical non-JSON behavior.
async function runTool(
  command: string,
  args: string[],
  config: { capture: boolean; env?: NodeJS.ProcessEnv | undefined },
): Promise<ToolRun> {
  const { capture } = { __proto__: null, ...config } as typeof config
  try {
    const result = await spawn(command, args, {
      env: config.env,
      shell: isWin32(),
      ...(capture ? { stdioString: true } : { stdio: 'inherit' }),
    })
    return toolRunResult(result.code, result.stdout, result.stderr, { capture })
  } catch (e) {
    if (e !== null && typeof e === 'object' && 'code' in e) {
      const out = e as {
        code: unknown
        stdout?: unknown | undefined
        stderr?: unknown | undefined
      }
      return toolRunResult(out.code, out.stdout, out.stderr, { capture })
    }
    throw e
  }
}

// ─── Per-tool runners ─────────────────────────────────────────────────────────

async function runAgentshield(config: {
  argsPrefix: readonly string[]
  capture: boolean
  executable: string
}): Promise<ToolRun> {
  const args = config.capture
    ? [...config.argsPrefix, 'scan', '--format', 'json']
    : [...config.argsPrefix, 'scan']
  return runTool(config.executable, args, config)
}

async function runZizmor(config: {
  argsPrefix: readonly string[]
  capture: boolean
  executable: string
}): Promise<ToolRun> {
  const cfg = { __proto__: null, ...config } as typeof config
  const args = cfg.capture
    ? [...config.argsPrefix, '--format', 'json', '.github/']
    : [...config.argsPrefix, '.github/']
  return withFilteredTlsChildEnv(env =>
    runTool(config.executable, args, { ...config, env }),
  )
}

async function runSkillSpector(config: {
  argsPrefix: readonly string[]
  capture: boolean
  executable: string
}): Promise<ToolRun> {
  const root = sharedClaudeSkillsPath(REPO_ROOT)
  const discovered = await discoverSkillDirectories(root)
  const forceFull =
    process.argv.includes('--all') ||
    process.argv.includes('--no-cache') ||
    process.env['VOWEN_SKILLSPECTOR_NO_CACHE'] === '1'
  const receiptPath = path.join(getVowenDlxDir(), '_skillspector-receipts.json')
  const receipts = forceFull
    ? { entries: {}, version: 1 as const }
    : readSkillReceipts(receiptPath)
  const toolPin = SKILLSPECTOR.version ?? ''
  const backportSha = '1413'
  const platformKey = `${process.platform}-${process.arch}`
  const plan = await planSkillScans({
    backportSha,
    directories: discovered.directories,
    forceFull,
    osvTtlMs: forceFull ? 0 : DEFAULT_OSV_TTL_MS,
    platformKey,
    receipts,
    repoRoot: REPO_ROOT,
    toolPin,
  })

  if (plan.state === 'skip-all' && discovered.incomplete.length === 0) {
    if (!config.capture) {
      logger.info(
        `SkillSpector: all ${discovered.directories.length} unchanged skills verified in cache; skipped scan.`,
      )
    }
    return toolRunResult(0, JSON.stringify({ incomplete: [], runs: [] }), '', {
      capture: true,
    })
  }

  const concurrency = resolveSkillSpectorConcurrency()
  const ordered = await sortSkillDirectoriesBySize(plan.toScan)
  if (!config.capture) {
    logger.info(
      `SkillSpector scans ${ordered.length}/${discovered.directories.length} skills on ${concurrency} worker(s) (LLM disabled; OSV.dev advisories).`,
    )
  }

  const runs = await runWithConcurrency(ordered, concurrency, async directory => {
    const skill = path.relative(REPO_ROOT, directory)
    const result = await withFilteredTlsChildEnv(env =>
      runTool(
        config.executable,
        [
          ...config.argsPrefix,
          'scan',
          directory,
          '--no-llm',
          '--fail-on-findings',
          '--fail-on-incomplete',
          '--format',
          'json',
        ],
        {
          capture: true,
          env: {
            ...env,
            ...vowenEnvRecord(),
          },
        },
      ),
    )
    return { code: result.code, output: result.rawStdout, skill }
  })

  runs.sort((a, b) => a.skill.localeCompare(b.skill, 'en-US'))
  let code = 0
  const nowMs = Date.now()
  let updatedReceipts = false
  const nextEntries = { ...receipts.entries }
  for (const run of runs) {
    if (run.code > code) {
      code = run.code
    }
    const rel = run.skill.split(path.sep).join('/')
    const digest = plan.digests[rel]
    if (digest && isPassingSkillReport(run.output, run.code)) {
      nextEntries[rel] = {
        backportSha,
        digest,
        passedAt: nowMs,
        toolPin,
      }
      updatedReceipts = true
    }
  }
  if (updatedReceipts && !forceFull) {
    await writeSkillReceipts(receiptPath, {
      entries: nextEntries,
      version: 1,
    }).catch(() => {})
  }

  const output = JSON.stringify({ incomplete: discovered.incomplete, runs })
  const findings = parseSkillSpectorRuns(output)
  return toolRunResult(
    findings.length > 0 ? Math.max(code, 1) : code,
    output,
    '',
    { capture: true },
  )
}

function readBrewVersionOutput(output: string): string | undefined {
  const firstLine = output.split(/\r?\n/u, 1)[0]?.trim() ?? ''
  const version = coerceVersion(firstLine.replace(/^Homebrew\s+/iu, '').trim())
  return version ? String(version) : undefined
}

function brewVersionIsAccepted(
  run: ToolRun,
  version?: string | undefined,
): boolean {
  return (
    run.code === 0 && version !== undefined && gte(version, BREW_MIN_VERSION)
  )
}

function rejectBrewVersion(
  envelope: SecurityEnvelope,
  run: ToolRun,
  version?: string | undefined,
): void {
  const code = run.code || 1
  envelope.byTool['brew-vulns'] = { code, count: 0 }
  logger.error(
    `Homebrew vulnerability scan unavailable. Where: ${BREWFILE_PATH}. Saw ${
      version ?? 'an unreadable version'
    }; wanted Homebrew ${BREW_MIN_VERSION} or newer. Fix: upgrade Homebrew and rerun pnpm run security.`,
  )
  process.exitCode = code
}

function brewScanIsIncomplete(parsed: BrewVulnsParseResult): boolean {
  return parsed.malformed || parsed.skippedFormulae.length > 0
}

function reportIncompleteBrewScan(parsed: BrewVulnsParseResult): void {
  logger.error(
    `Homebrew vulnerability scan incomplete. Where: ${BREWFILE_PATH}. Saw ${
      parsed.malformed
        ? 'malformed JSON'
        : `unscanned formulae: ${parsed.skippedFormulae.join(', ')}`
    }; wanted complete OSV results. Fix: trust every enrolled tap, repair Homebrew, and rerun pnpm run security.`,
  )
}

async function scanBrewfileVulnerabilities(
  envelope: SecurityEnvelope,
): Promise<void> {
  if (!existsSync(BREWFILE_PATH)) {
    return
  }
  if (!(await hasExecutable('brew'))) {
    envelope.skipped.push('brew-vulns')
    return
  }
  const versionRun = await runTool('brew', ['--version'], { capture: true })
  const version = readBrewVersionOutput(versionRun.rawStdout)
  if (!brewVersionIsAccepted(versionRun, version)) {
    rejectBrewVersion(envelope, versionRun, version)
    return
  }
  const run = await runTool(
    'brew',
    ['vulns', `--brewfile=${BREWFILE_PATH}`, '--deps', '--json'],
    { capture: true },
  )
  const parsed = parseBrewVulnsJson(run.rawStdout)
  envelope.findings.push(...parsed.findings)
  envelope.byTool['brew-vulns'] = {
    code: run.code,
    count: parsed.findings.length,
  }
  if (parsed.findings.length > 0) {
    printSummary(parsed.findings)
  }
  const incomplete = brewScanIsIncomplete(parsed)
  if (incomplete) {
    reportIncompleteBrewScan(parsed)
  }
  if (run.code !== 0 || incomplete || parsed.findings.length > 0) {
    process.exitCode = run.code || 1
  }
}

// ─── Human-readable summary ───────────────────────────────────────────────────

function printSummary(findings: Finding[]): void {
  if (findings.length === 0) {
    return
  }
  const byTool = new Map<string, Finding[]>()
  for (let i = 0, { length } = findings; i < length; i += 1) {
    const f = findings[i]!
    const bucket = byTool.get(f.tool) ?? []
    bucket.push(f)
    byTool.set(f.tool, bucket)
  }
  for (const [tool, fs] of byTool) {
    logger.error('')
    logger.info(`${tool} findings (${fs.length}):`)
    for (const f of fs) {
      const loc = [f.file, f.line].filter(Boolean).join(':')
      const rule = f.rule ? ` ${f.rule}` : ''
      const sev = f.severity ? ` [${f.severity}]` : ''
      logger.info(`  ${loc ? `${loc} —` : ''}${sev}${rule} ${f.message}`)
    }
  }
}

// ─── Scanner dispatch ─────────────────────────────────────────────────────────

/**
 * One scanner: the binary to look for, how to invoke it, and how to read what
 * it printed.
 */
export interface SecurityScanner {
  readonly binary: string
  readonly parse: (output: string) => Finding[]
  readonly resolve: () =>
    | ManagedScannerInvocation
    | Promise<ManagedScannerInvocation | undefined>
    | undefined
  readonly run: (config: {
    argsPrefix: readonly string[]
    capture: boolean
    executable: string
  }) => Promise<ToolRun>
}

/**
 * Run one scanner into `envelope`. A missing binary is recorded as skipped
 * with the install hint, never a failure. `failed` means the tool exited
 * nonzero in streaming mode, which the caller decides whether to stop on.
 */
export async function scanWithSecurityTool(config: {
  captureJson: boolean
  envelope: SecurityEnvelope
  scanner: SecurityScanner
}): Promise<'failed' | 'ok'> {
  const { captureJson, envelope, scanner } = {
    __proto__: null,
    ...config,
  } as typeof config
  const invocation = await scanner.resolve()
  if (!invocation) {
    envelope.skipped.push(scanner.binary)
    if (!captureJson) {
      logger.info(
        `${scanner.binary} not installed; run "pnpm run setup:security-tools" to install`,
      )
    }
    return 'ok'
  }
  const run = await scanner.run({
    argsPrefix: invocation.argsPrefix,
    capture: captureJson,
    executable: invocation.command,
  })
  if (captureJson) {
    const found = scanner.parse(run.stdout)
    envelope.findings.push(...found)
    envelope.byTool[scanner.binary] = { code: run.code, count: found.length }
    return 'ok'
  }
  if (run.code !== 0) {
    process.exitCode = run.code
    return 'failed'
  }
  return 'ok'
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const json = process.argv.includes('--json')
  const envelope: SecurityEnvelope = {
    byTool: {},
    findings: [],
    skipped: [],
  }

  // AgentShield runs first, and a nonzero exit from it stops the run: its
  // surface is `.claude/` config, so a finding there can invalidate what the
  // later scanners are reading.
  const agentshieldResult = await scanWithSecurityTool({
    captureJson: json,
    envelope,
    scanner: {
      binary: 'agentshield',
      parse: parseAgentshieldOutput,
      resolve: resolveManagedAgentShield,
      run: runAgentshield,
    },
  })
  if (agentshieldResult === 'failed') {
    return
  }

  if (json) {
    const zizmorEnv: SecurityEnvelope = { byTool: {}, findings: [], skipped: [] }
    const brewEnv: SecurityEnvelope = { byTool: {}, findings: [], skipped: [] }
    const skillEnv: SecurityEnvelope = { byTool: {}, findings: [], skipped: [] }
    await Promise.all([
      scanWithSecurityTool({
        captureJson: true,
        envelope: zizmorEnv,
        scanner: {
          binary: 'zizmor',
          parse: parseZizmorJson,
          resolve: resolveManagedZizmor,
          run: runZizmor,
        },
      }),
      scanBrewfileVulnerabilities(brewEnv),
      scanWithSecurityTool({
        captureJson: true,
        envelope: skillEnv,
        scanner: {
          binary: 'skillspector',
          parse: parseSkillSpectorRuns,
          resolve: resolveManagedSkillSpector,
          run: runSkillSpector,
        },
      }),
    ])
    for (const part of [zizmorEnv, brewEnv, skillEnv]) {
      envelope.findings.push(...part.findings)
      envelope.skipped.push(...part.skipped)
      Object.assign(envelope.byTool, part.byTool)
    }
  } else {
    await scanWithSecurityTool({
      captureJson: false,
      envelope,
      scanner: {
        binary: 'zizmor',
        parse: parseZizmorJson,
        resolve: resolveManagedZizmor,
        run: runZizmor,
      },
    })

    await scanBrewfileVulnerabilities(envelope)

    await scanWithSecurityTool({
      captureJson: false,
      envelope,
      scanner: {
        binary: 'skillspector',
        parse: parseSkillSpectorRuns,
        resolve: resolveManagedSkillSpector,
        run: runSkillSpector,
      },
    })
  }

  if (json) {
    if (envelope.findings.length > 0) {
      printSummary(envelope.findings)
    }
    logger.info(JSON.stringify(envelope, undefined, 2))
    // Exit nonzero when any tool reported findings or itself exited nonzero so
    // callers can use the exit code without parsing the envelope.
    const anyNonzero = Object.values(envelope.byTool).some(
      t => t.code !== 0 || t.count > 0,
    )
    if (anyNonzero && process.exitCode === undefined) {
      process.exitCode = 1
    }
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'runs AgentShield, Zizmor, SkillSpector, and Homebrew vulnerability scans over the repository',
  help: `Usage: pnpm run security [flags]

  --json        emit the unified findings envelope as JSON instead of streaming live output
  --all         bypass SkillSpector passing-skill receipt cache
  --no-cache    alias for --all
  --workers=N   override SkillSpector worker concurrency (1-16)`,
  json: 'native',
  intents: [
    'run security scan across repo',
    'run repository security scan',
    'scan repo with agentshield zizmor skillspector',
    'audit security vulnerabilities across repository',
  ],
}

// Entrypoint-guarded: importing this module (unit tests of its exported
// helpers) must not execute the script.
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
