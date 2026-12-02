/**
 * C++ coverage delegates prepare/report; vowen owns instrumented executor
 * deadlines.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import {
  lineCoverageForRoot,
  lineCoverageFromLcovText,
  readRepoCapabilities,
} from './lane-contract.mts'
import type { CoverageLane, LaneResult } from './lane-contract.mts'
import { expandLanePaths } from './lane-paths.mts'
import { NativePhases } from './native-phases.mts'
import type { NativeSpeed } from './native-phases.mts'

export const CPP_LANE_DELEGATE = 'scripts/repo/cover-cpp.mts'
export function appliesTo(config: unknown): string[] | undefined {
  return readRepoCapabilities(config).cpp ?? undefined
}
export interface CppCoveragePlan {
  version: 1
  executors: Array<{
    command: string
    args: string[]
    cwd: string
    lane: NativeSpeed
    env?: NodeJS.ProcessEnv | undefined
  }>
  reports: Array<{ root: string; path: string }>
}
export function parseCppPlan(
  text: string,
  roots: readonly string[],
): CppCoveragePlan {
  const plan = JSON.parse(text) as CppCoveragePlan
  if (
    plan.version !== 1 ||
    !Array.isArray(plan.executors) ||
    !Array.isArray(plan.reports) ||
    !plan.executors.length
  ) {
    throw new Error(
      'C++ coverage requires phase manifest version 1 with instrumented executors',
    )
  }
  for (const executor of plan.executors) {
    validateCppExecutor(executor)
  }
  if (
    plan.reports.length !== roots.length ||
    new Set(plan.reports.map(r => r.root)).size !== roots.length
  ) {
    throw new Error(
      'C++ report manifest does not cover every declared root exactly once',
    )
  }
  for (const report of plan.reports) {
    if (
      !roots.includes(report.root) ||
      typeof report.path !== 'string' ||
      !path.isAbsolute(report.path)
    ) {
      throw new Error('Invalid C++ coverage report path or root')
    }
  }
  return plan
}
export async function run(
  ctx: Parameters<CoverageLane['run']>[0],
): Promise<LaneResult> {
  const phases = new NativePhases(ctx)
  mkdirSync(ctx.scratchDir, { recursive: true })
  mkdirSync(ctx.detailDir, { recursive: true })
  const detailPath = path.join(ctx.detailDir, 'cpp.lcov')
  const delegate = path.join(ctx.repoRoot, CPP_LANE_DELEGATE)
  const manifest = path.join(ctx.scratchDir, 'cpp-plan.json')
  const roots = expandLanePaths(ctx.repoRoot, ctx.paths)
  const common = ['--manifest', manifest, '--scratch-dir', ctx.scratchDir]
  for (const root of roots) {
    common.push('--path', root)
  }
  let exitCode = 0
  let notApplicable = false
  const chunks: string[] = []
  let failure: string | undefined
  try {
    const plan = await prepareCppPlan(
      ctx,
      phases,
      delegate,
      common,
      manifest,
      roots,
    )
    const selected = plan.executors.filter(
      e => !ctx.speedLane || e.lane === ctx.speedLane,
    )
    notApplicable = selected.length === 0
    const beforeTests = phases.snapshotTests()
    for (let i = 0, { length } = selected; i < length; i += 1) {
      const executor = selected[i]!
      const result = await phases.run(
        executor.lane,
        executor.command,
        executor.args,
        executor.cwd,
        executor.env,
      )
      exitCode ||= result.exitCode
    }
    const rootTestExit = phases.requireTestsSince(
      beforeTests,
      selected.map(executor => executor.lane),
    )
    exitCode ||= rootTestExit
    if (!notApplicable) {
      const reportExit = await collectCppReports(
        ctx,
        phases,
        delegate,
        common,
        plan,
        chunks,
      )
      exitCode ||= reportExit
    }
  } catch (error) {
    failure = String(error)
    ctx.logger.error(failure)
    exitCode ||= 1
  }
  const combined = chunks.join('\n')
  writeFileSync(detailPath, combined, 'utf8')
  const summary = lineCoverageFromLcovText(combined, ctx.repoRoot)
  return {
    laneId: 'cpp',
    capability: 'cpp',
    measured: summary.total > 0,
    summary,
    detailPath,
    exitCode: exitCode || (!summary.total && !notApplicable ? 1 : 0),
    timing: phases.timing,
    skippedReason:
      failure ??
      (notApplicable
        ? 'No C++ executors in the selected speed lane'
        : undefined),
  }
}
export const cppLane: CoverageLane = {
  appliesTo,
  capability: 'cpp',
  id: 'cpp',
  run,
}

function validateCppExecutor(
  executor: CppCoveragePlan['executors'][number],
): void {
  if (
    typeof executor.command !== 'string' ||
    !executor.command ||
    !Array.isArray(executor.args) ||
    executor.args.some(arg => typeof arg !== 'string') ||
    !path.isAbsolute(executor.cwd) ||
    !['fast', 'mid', 'slow'].includes(executor.lane) ||
    (executor.env !== undefined &&
      (typeof executor.env !== 'object' ||
        executor.env === null ||
        Object.values(executor.env).some(value => typeof value !== 'string')))
  ) {
    throw new Error('Invalid C++ instrumented executor')
  }
}

async function collectCppReports(
  ctx: Parameters<CoverageLane['run']>[0],
  phases: NativePhases,
  delegate: string,
  common: string[],
  plan: CppCoveragePlan,
  chunks: string[],
): Promise<number> {
  const reported = await phases.run(
    'report',
    process.execPath,
    [delegate, '--phase', 'report', ...common],
    ctx.repoRoot,
  )
  let reportExitCode = reported.exitCode
  for (const report of plan.reports) {
    const text = existsSync(report.path)
      ? readFileSync(report.path, 'utf8')
      : ''
    const total = lineCoverageForRoot(text, ctx.repoRoot, report.root).total
    const persistentPath = path.join(
      ctx.detailDir,
      'cpp-root-' + phases.timing.roots.length + '.lcov',
    )
    writeFileSync(persistentPath, text, 'utf8')
    phases.timing.roots.push({
      root: report.root,
      total,
      report: persistentPath,
    })
    if (!total) {
      reportExitCode ||= 1
    }
    chunks.push(text)
  }
  return reportExitCode
}

async function prepareCppPlan(
  ctx: Parameters<CoverageLane['run']>[0],
  phases: NativePhases,
  delegate: string,
  common: string[],
  manifest: string,
  roots: string[],
): Promise<CppCoveragePlan> {
  if (!existsSync(delegate)) {
    throw new Error(
      'Required C++ coverage phase delegate is missing: ' + delegate,
    )
  }
  if (!roots.length) {
    throw new Error('Declared C++ roots do not exist')
  }
  const prepared = await phases.run(
    'prepare',
    process.execPath,
    [delegate, '--phase', 'prepare', ...common],
    ctx.repoRoot,
  )
  if (prepared.exitCode) {
    throw new Error(prepared.stderr || 'C++ instrumented preparation failed')
  }
  if (!existsSync(manifest)) {
    throw new Error(
      'C++ delegate does not implement the version 1 phase manifest',
    )
  }
  const plan = parseCppPlan(readFileSync(manifest, 'utf8'), roots)

  return plan
}
