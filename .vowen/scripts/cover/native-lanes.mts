import { formatCoveragePct, validateLineCounts } from './line-totals.mts'
import type { CoverageComponent, LaneCoverageTotals } from './line-totals.mts'
import type { CoverageBudgetPolicy } from './budget-allowances.mts'
/*
 * @file Native-lane orchestration for the vowen coverage runner. `cover/run.mts`
 *   calls exactly one function here, `runNativeLanes`, and reports what it
 *   hands back, so every native-lane decision lives in this module instead of
 *   growing a runner that already sits past the file-size soft cap. Three jobs:
 *
 *   1. Run the repo's active native lanes, one at a time, through the injected
 *      command runner.
 *   2. Fold their executable counts into one native-only tally plus the aligned
 *      per-lane breakdown the cover output prints.
 *   3. Persist `lane-summary.json`, the artifact the coverage-lanes-are-wired
 *      check reads.
 *
 *   The invariant every piece serves: a lane never disappears quietly. A lane
 *   whose toolchain is absent reports an explicit skip and STILL prints a
 *   SKIPPED line; a lane that declared a capability and then measured nothing
 *   exits non-zero, a call the lane itself owns — see ./lane-contract.mts. A
 *   lane missing from the output reads as "nothing here to measure", which is
 *   half a false-green.
 *   A repo with no native lanes pays nothing: the active set is empty, so no
 *   directory is created, no command runs, and the outcome is empty.
 */

import { mkdirSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '../paths/normalize.mts'
import { spawn as spawnNative } from 'node:child_process'
import process from 'node:process'

import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import { readVowenConfigObject, resolveActiveLanes } from './lanes.mts'
import type { ActiveLane } from './lanes.mts'
import type {
  LaneCapability,
  LaneCommandRunner,
  LaneLogger,
  LaneResult,
  NativeLaneId,
} from './lane-contract.mts'

/**
 * One lane's row in the persisted artifact. `detailPath` and `skippedReason`
 * are the two halves of "what happened": a measured lane names its detail
 * report, a skipped lane names why it stood down.
 */
export interface LaneSummaryEntry {
  unit: 'lines' | 'statements'
  timing?: LaneResult['timing'] | undefined
  capability: LaneCapability
  covered: number
  detailPath: string | undefined
  laneId: NativeLaneId
  measured: boolean
  pct: string
  skippedReason: string | undefined
  total: number
}

/**
 * The `lane-summary.json` payload. The coverage-lanes-are-wired check reads
 * this file to prove a declared lane actually ran, so it records every lane the
 * run touched, skipped ones included. `lanes` is keyed by lane id (`rust` /
 * `go` / `cpp`), the SAME shape the check's `readLaneEntry` looks a lane up by;
 * a plain array here would make the gate read nothing and go inert.
 */
export interface LaneSummaryArtifact {
  generatedAt: string
  lanes: Record<string, LaneSummaryEntry>
}

/**
 * What each lane needs to do its work. `runner` and `logger` are injected so a
 * test drives the whole fold without spawning a toolchain.
 */
export interface NativeLaneRunContext {
  budgetPolicy?: CoverageBudgetPolicy | undefined
  spentMs?: Partial<Record<'fast' | 'mid' | 'slow', number>> | undefined
  speedLane?: 'fast' | 'mid' | 'slow' | undefined
  detailDir: string
  logger: LaneLogger
  repoRoot: string
  runner: LaneCommandRunner
  scratchDir: string
}

/**
 * Everything `cover/run.mts` needs from part A. `combined` is the NATIVE-ONLY
 * executable tally, the sum of covered units over the sum of total units across
 * measured lanes; it is undefined when no lane measured, which is how a
 * skip-only run stays out of the combined percentage instead of dragging it to
 * zero.
 */
export interface NativeLanesOutcome {
  spentMs?: Partial<Record<'fast' | 'mid' | 'slow', number>> | undefined
  breakdownLines: string[]
  combined: LaneCoverageTotals | undefined
  exitCode: number
  results: LaneResult[]
}

/**
 * Terminate only the owned process group, including instrumented descendants.
 */
export interface TerminateNativeTreeOptions {
  signal?: NodeJS.Signals | undefined
  kill?: typeof process.kill | undefined
}

export function terminateNativeTree(
  pid: number,
  options?: TerminateNativeTreeOptions | undefined,
): void {
  const opts = { __proto__: null, ...options } as TerminateNativeTreeOptions
  const signal = opts.signal ?? 'SIGTERM'
  const kill = opts.kill ?? process.kill
  if (!Number.isInteger(pid) || pid <= 1) {
    return
  }
  if (process.platform === 'win32') {
    // Windows has no POSIX process groups; taskkill /T owns tree termination.
    spawnNative('taskkill', ['/pid', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      timeout: 5000,
    })
  } else {
    try {
      kill(-pid, signal)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        throw error
      }
    }
  }
}

// Native executors need a process group: the generic promise wrapper does not
// forward detached, so its timeout can leave instrumented grandchildren alive.
export const defaultLaneCommandRunner: LaneCommandRunner = (
  cmd,
  args,
  config,
) =>
  new Promise((resolve, reject) => {
    const child = spawnNative(cmd, args, {
      cwd: config.cwd,
      env: { ...process.env, ...config.env },
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let forceTimer: ReturnType<typeof setTimeout> | undefined
    const terminate = () => {
      timedOut = true
      terminateNativeTree(child.pid!)
      forceTimer = setTimeout(() => {
        terminateNativeTree(child.pid!, { signal: 'SIGKILL' })
      }, 1000)
    }
    const timer =
      config.timeoutMs === undefined
        ? undefined
        : setTimeout(terminate, config.timeoutMs)
    child.stdout.on('data', chunk => {
      stdout += String(chunk)
    })
    child.stderr.on('data', chunk => {
      stderr += String(chunk)
    })
    const clear = () => {
      clearTimeout(timer)
      clearTimeout(forceTimer)
      process.removeListener('SIGINT', terminate)
      process.removeListener('SIGTERM', terminate)
    }
    process.once('SIGINT', terminate)
    process.once('SIGTERM', terminate)
    child.on('error', error => {
      clear()
      reject(error)
    })
    child.on('close', code => {
      // A leader may exit before descendants: kill the whole owned group before
      // cancelling escalation so an inherited pipe cannot outlive the budget.
      if (timedOut) {
        terminateNativeTree(child.pid!, { signal: 'SIGKILL' })
      }
      clear()
      resolve({
        exitCode: timedOut ? 124 : (code ?? 1),
        stdout,
        stderr,
        timedOut,
      })
    })
  })

/**
 * A lane result's executable counts. The contract in ./lane-contract.mts
 * carries them nested under `summary`, which is undefined for a lane that
 * produced no report at all; that reads as 0/0 here, and 0/0 is the
 * collected-nothing signal the lane itself already turned into a non-zero
 * exit.
 */
export function laneLineCounts(result: LaneResult): {
  covered: number
  total: number
} {
  return {
    covered: result.summary?.covered ?? 0,
    total: result.summary?.total ?? 0,
  }
}

/**
 * One line per lane for the cover output, left-aligned on the widest lane id so
 * the numbers stack in a column. A measured lane prints its percentage, its raw
 * counts, and the repo-relative path to its detail report; a skipped lane
 * prints SKIPPED and the reason.
 * A skip line ALWAYS prints. Dropping the line for a lane that stood down is
 * how a run silently stops measuring a whole language, so a lane with no
 * reported reason still gets a row saying so.
 */
export function laneBreakdownLines(
  repoRoot: string,
  results: readonly LaneResult[],
): string[] {
  let width = 0
  for (let i = 0, { length } = results; i < length; i += 1) {
    width = Math.max(width, results[i]!.laneId.length)
  }
  const lines: string[] = []
  for (let i = 0, { length } = results; i < length; i += 1) {
    const result = results[i]!
    const label = result.laneId.padEnd(width, ' ')
    if (!result.measured) {
      lines.push(
        `  ${label}  SKIPPED — ${result.skippedReason ?? 'no reason reported'}`,
      )
      continue
    }
    const { covered, total } = laneLineCounts(result)
    const pct = formatCoveragePct(covered, total)
    const counts = `(${covered}/${total})`
    const detail = result.detailPath
      ? `  detail: ${normalizePath(path.relative(repoRoot, result.detailPath))}`
      : ''
    lines.push(
      `  ${label}  ${result.laneId === 'go' ? 'statements' : 'lines'}: ${pct}% ${counts}${detail}`,
    )
  }
  return lines
}

/**
 * The native-only executable tally: covered units summed over total units,
 * across MEASURED lanes only. Undefined when no lane measured, so a run where
 * every lane skipped reports "no native coverage" instead of 0.00%.
 */
export function nativeLineTotals(
  results: readonly LaneResult[],
): LaneCoverageTotals | undefined {
  let covered = 0
  let measuredLanes = 0
  let total = 0
  const components: CoverageComponent[] = []
  const laneIds = new Set<string>()
  for (let i = 0, { length } = results; i < length; i += 1) {
    const result = results[i]!
    if (laneIds.has(result.laneId)) {
      throw new Error(`Duplicate coverage lane: ${result.laneId}`)
    }
    laneIds.add(result.laneId)
    if (!result.measured) {
      continue
    }
    const counts = laneLineCounts(result)
    validateLineCounts(counts.covered, counts.total)
    components.push({
      lane: result.laneId,
      unit: result.laneId === 'go' ? 'statements' : 'lines',
      ...counts,
    })
    covered += counts.covered
    measuredLanes += 1
    total += counts.total
  }
  if (measuredLanes === 0) {
    return undefined
  }
  return { components, covered, pct: formatCoveragePct(covered, total), total }
}

/**
 * Write the lane-summary artifact the coverage-lanes-are-wired check reads.
 * Written through the mirror lock, the same way the bun lane writes the badge
 * summary, because a read-only vowen mirror EACCESes a plain write. Returns the
 * path so the caller can name the file it produced.
 */
export function persistLaneSummary(
  coverageDir: string,
  outcome: NativeLanesOutcome,
): string {
  const summaryPath = path.join(coverageDir, 'lane-summary.json')
  const lanes: Record<string, LaneSummaryEntry> = {}
  for (let i = 0, { length } = outcome.results; i < length; i += 1) {
    const result = outcome.results[i]!
    const { covered, total } = laneLineCounts(result)
    lanes[result.laneId] = {
      unit: result.laneId === 'go' ? 'statements' : 'lines',
      timing: result.timing,
      capability: result.capability,
      covered,
      detailPath: result.detailPath,
      laneId: result.laneId,
      measured: result.measured,
      pct: formatCoveragePct(covered, total),
      skippedReason: result.skippedReason,
      total,
    }
  }
  const artifact: LaneSummaryArtifact = {
    generatedAt: new Date().toISOString(),
    lanes,
  }
  mkdirSync(coverageDir, { recursive: true })
  writeThroughMirrorLock(
    summaryPath,
    `${JSON.stringify(artifact, undefined, 2)}\n`,
  )
  return summaryPath
}

/**
 * Run an explicit lane list and fold the results. This is the entry point a
 * test drives with stub lanes; `runNativeLanes` is the same fold with the
 * active set resolved from the repo config.
 * Lanes run SEQUENTIALLY on purpose. Each native lane saturates every core —
 * cargo-llvm-cov builds and runs the whole crate graph, `go test` fans out
 * across packages — so running cargo and go together double-thrashes the
 * machine, finishes slower than the sequence, and makes both lanes' timings
 * noise.
 */
export async function runLanesSequentially(
  lanes: readonly ActiveLane[],
  context: NativeLaneRunContext,
): Promise<NativeLanesOutcome> {
  if (lanes.length === 0) {
    // A TypeScript-only repo pays nothing: no directory, no command, no
    // artifact rows.
    return {
      breakdownLines: [],
      combined: undefined,
      exitCode: 0,
      results: [],
    }
  }
  mkdirSync(context.detailDir, { recursive: true })
  mkdirSync(context.scratchDir, { recursive: true })
  const results: LaneResult[] = []
  const spentMs = context.spentMs ?? {}
  let exitCode = 0
  for (let i = 0, { length } = lanes; i < length; i += 1) {
    // Each active lane measures the paths IT declared, so the shared context
    // is widened per lane rather than carrying one repo-wide path list.
    const { lane, paths } = lanes[i]!
    const result = await lane.run({ ...context, paths, spentMs })
    results.push(result)
    // The FIRST non-zero lane exit wins, so a later green lane cannot mask an
    // earlier failure and the real code survives to the caller.
    exitCode = exitCode === 0 ? result.exitCode : exitCode
    if (!result.measured && !context.speedLane) {
      exitCode ||= 1
    }
  }
  return {
    spentMs,
    breakdownLines: laneBreakdownLines(context.repoRoot, results),
    combined: nativeLineTotals(results),
    exitCode,
    results,
  }
}

/**
 * Part A of the coverage run: resolve the repo's active native lanes and run
 * them. `repoConfig` is injectable so a test drives resolution without a
 * vowen.json on disk; the default reads the live one.
 */
export async function runNativeLanes(config: {
  budgetPolicy?: CoverageBudgetPolicy | undefined
  spentMs?: Partial<Record<'fast' | 'mid' | 'slow', number>> | undefined
  speedLane?: 'fast' | 'mid' | 'slow' | undefined
  detailDir: string
  logger: LaneLogger
  // Vowen optional-explicit-undefined convention: the explicit | undefined on
  // an optional is intentional, not redundant.
  // oxlint-disable-next-line typescript/no-redundant-type-constituents -- vowen
  repoConfig?: unknown | undefined
  repoRoot: string
  runner: LaneCommandRunner
  scratchDir: string
}): Promise<NativeLanesOutcome> {
  const cfg = { __proto__: null, ...config } as typeof config
  const repoConfig = cfg.repoConfig ?? readVowenConfigObject(cfg.repoRoot)
  return await runLanesSequentially(resolveActiveLanes(repoConfig), {
    budgetPolicy: cfg.budgetPolicy,
    speedLane: cfg.speedLane,
    spentMs: { ...cfg.spentMs },
    detailDir: cfg.detailDir,
    logger: cfg.logger,
    repoRoot: cfg.repoRoot,
    runner: cfg.runner,
    scratchDir: cfg.scratchDir,
  })
}
