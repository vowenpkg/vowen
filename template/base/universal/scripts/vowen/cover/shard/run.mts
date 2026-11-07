import {
  copyFileSync,
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { parseCLI } from 'vitest/node'

import { buildWithSourceMaps, resolveRunPlan } from '../execution.mts'
import type { RunPlan } from '../execution.mts'
import { runCoverageAttempts } from '../run.mts'
import { coverBudgetMs } from '../../constants/test-budget.mts'
import { gitSync } from '../../git/exec.mts'
import { COVERAGE_DIR, REPO_ROOT } from '../../paths.mts'
import { COVERAGE_SCOPE } from '../scope.mts'
import { strictDeleteSync } from '../../fs/strict.mts'
import {
  coverageRunBudgetMs,
  readCoverageBudgets,
} from '../budget-allowances.mts'
import { discoverShardTests } from './discovery.mts'
import { selectShardCoverageReport } from './coverage.mts'
import { captureShardInventory } from './inventory.mts'
import type { ShardTestIdentity } from './paths.mts'
import type { ShardExecutionReport } from './reporter.mts'
import { writeShardReceipt } from '../shards.mts'
import { reservedCoverageHead } from './revision.mts'
import { restoreCoverageBuildArtifact } from '../build-artifact.mts'
import { resolveShardCoverageSources } from './sources.mts'
import {
  discoverEmptyCoveragePartitions,
  serializeCoveragePartitions,
} from './partitions.mts'
import {
  getEnvValue,
  safeProcessEnv,
} from '@fleet/lib-stable/env/rewire'

export function parseCoverageShardArgs(args: readonly string[]): {
  index: number
  count: number
} {
  // Capture positive decimal index/count; reject zero and leading zeros.
  const pattern = /^--shard=([1-9]\d*)\/([1-9]\d*)$/u
  const match = args.length === 1 ? pattern.exec(args[0] ?? '') : undefined
  const index = Number(match?.[1])
  const count = Number(match?.[2])
  if (
    !Number.isSafeInteger(index) ||
    !Number.isSafeInteger(count) ||
    index > count
  ) {
    throw new Error(
      'Invalid coverage shard arguments. Expected --shard=index/count with positive safe integers and index <= count. Fix the collection arguments.',
    )
  }
  return { index, count }
}

export function coverageShardHead(root: string): string {
  const result = gitSync(['rev-parse', 'HEAD'], { cwd: root })
  const head = String(result.stdout).trim()
  const workflowHead = getEnvValue('GITHUB_SHA')
  const expected =
    getEnvValue('KEEL_COVERAGE_SOURCE_SHA') ??
    (workflowHead && workflowHead !== head
      ? (reservedCoverageHead() ?? workflowHead)
      : workflowHead)
  if (
    result.status !== 0 ||
    !/^[a-f\d]{40}(?:[a-f\d]{24})?$/u.test(head) ||
    (expected !== undefined &&
      (!/^[a-f\d]{40}(?:[a-f\d]{24})?$/u.test(expected) || expected !== head))
  ) {
    throw new Error(
      'Coverage shard revision mismatch. Expected the pinned source commit. Restore the pinned checkout before coverage.',
    )
  }
  return head
}

export function resolveShardRunPlan(root: string): RunPlan {
  if (
    COVERAGE_SCOPE ||
    getEnvValue('KEEL_LANE') ||
    getEnvValue('KEEL_COVER_LANE')
  ) {
    throw new Error(
      'Coverage shards require all speed lanes. Remove lane-scoping environment variables.',
    )
  }
  const previous = process.argv
  try {
    process.argv = previous.slice(0, 2)
    const plan = resolveRunPlan(root)
    if (plan.runner !== 'vitest' || plan.configErrors.length) {
      throw new Error(
        'Coverage shards require a valid Vitest coverage configuration. Fix the repository coverage settings.',
      )
    }
    return plan
  } finally {
    process.argv = previous
  }
}

export async function prepareShardInventory(
  root: string,
  plan: RunPlan,
  shard?: { index: number; count: number } | undefined,
) {
  const expected: ShardTestIdentity[] = []
  const planned: ShardTestIdentity[] = []
  const configs = new Set<string>(
    globSync(
      [
        '.config/{repo,keel}/**/*.{mts,json}',
        'template/base/universal/.config/vowen/**/*.mts',
        'package.json',
        'pnpm-lock.yaml',
        'pnpm-workspace.yaml',
      ],
      { cwd: root, exclude: ['**/node_modules/**'] },
    ),
  )
  const previous = safeProcessEnv()!['KEEL_LANE']
  const previousCoverage = safeProcessEnv()!['COVERAGE']
  try {
    process.env['COVERAGE'] = 'true'
    for (const lane of ['fast', 'mid', 'slow']) {
      process.env['KEEL_LANE'] = lane
      for (const [suite, args] of [
        ['main', plan.mainVitestArgs],
        ['isolated', plan.isolatedVitestArgs],
      ] as const) {
        if (!args) {
          continue
        }
        const cli = parseCLI([
          'vitest',
          ...args.slice(2),
          ...(shard ? [`--shard=${shard.index}/${shard.count}`] : []),
        ])
        const configFile =
          typeof cli.options.config === 'string'
            ? cli.options.config
            : '.config/repo/vitest.config.mts'
        configs.add(configFile)
        const discovered = await discoverShardTests({
          root,
          configFile,
          lane,
          suite,
          vitestOptions: { ...cli.options, coverage: { enabled: false } },
          filters: cli.filter,
        })
        expected.push(...discovered.all)
        planned.push(...discovered.assigned)
      }
    }
  } finally {
    if (previousCoverage === undefined) {
      delete process.env['COVERAGE']
    } else {
      process.env['COVERAGE'] = previousCoverage
    }
    if (previous === undefined) {
      delete process.env['KEEL_LANE']
    } else {
      process.env['KEEL_LANE'] = previous
    }
  }
  const inventory = captureShardInventory({
    root,
    head: coverageShardHead(root),
    configFiles: [...configs],
    sourceFiles: resolveShardCoverageSources(root),
    expected,
  })
  return { __proto__: null, inventory, planned }
}

async function prepareCoverageShardBuild(root: string): Promise<boolean> {
  const sharedBuild = getEnvValue('KEEL_COVERAGE_BUILD_ARTIFACT')
  if (sharedBuild && restoreCoverageBuildArtifact(root, sharedBuild)) {
    return false
  }
  return buildWithSourceMaps(root)
}

export async function collectCoverageShard(shard: {
  index: number
  count: number
}): Promise<string> {
  const root = REPO_ROOT
  const plan = resolveShardRunPlan(root)
  coverageShardHead(root)
  if (await prepareCoverageShardBuild(root)) {
    throw new Error(
      'Coverage shard build failed. Fix the build before collecting coverage.',
    )
  }
  const { inventory, planned } = await prepareShardInventory(root, plan, shard)
  const artifactDir = path.join(
    root,
    '.cache/vowen/coverage-shards',
    String(shard.index),
  )
  if (existsSync(artifactDir)) {
    strictDeleteSync(artifactDir, { base: path.dirname(artifactDir) })
  }
  mkdirSync(artifactDir, { recursive: true })
  const executionDir = path.join(artifactDir, 'execution')
  const previous = safeProcessEnv()!['KEEL_COVER_SHARD_REPORT_DIR']
  const previousEmptyPartitions =
    safeProcessEnv()!['KEEL_COVER_EMPTY_SHARD_PARTITIONS']
  const previousEvents = safeProcessEnv()!['KEEL_COVER_MEASURE_EVENTS']
  const measureReporter = path.join(
    root,
    'scripts/vowen/cover/measure-reporter.mts',
  )
  const reporter = path.join(root, 'scripts/vowen/cover/shard/reporter.mts')
  const append = (args: string[]) => [
    ...args,
    `--shard=${shard.index}/${shard.count}`,
    '--coverage.reporter=json',
    '--reporter=default',
    `--reporter=${reporter}`,
    `--reporter=${measureReporter}`,
  ]
  const policy = readCoverageBudgets(root)
  try {
    process.env['KEEL_COVER_SHARD_REPORT_DIR'] = executionDir
    process.env['KEEL_COVER_MEASURE_EVENTS'] = path.join(
      artifactDir,
      'module-events.jsonl',
    )
    process.env['KEEL_COVER_EMPTY_SHARD_PARTITIONS'] =
      serializeCoveragePartitions(
        discoverEmptyCoveragePartitions({
          assigned: planned,
          isolatedEnabled: Boolean(plan.isolatedVitestArgs),
        }),
      )
    let reports: Array<{ path: string; tier: string }> = []
    const result = await runCoverageAttempts({
      budgetPolicy: policy,
      budgetMs: coverageRunBudgetMs(policy, coverBudgetMs()),
      expectedTiers: [
        'shared',
        ...(plan.isolatedVitestArgs ? ['isolated'] : []),
      ],
      mainVitestArgs: append(plan.mainVitestArgs),
      isolatedVitestArgs: plan.isolatedVitestArgs
        ? append(plan.isolatedVitestArgs)
        : undefined,
    }).finally(() => {
      reports = copyShardReports(artifactDir)
      copyShardDiagnostics(artifactDir)
    })
    if (
      result.suiteResults.combined.exitCode ||
      result.suiteResults.combined.timedOut ||
      result.captureIncomplete ||
      result.tierDropped ||
      result.conversionEmptyDespiteProfiles ||
      !result.aggregateCoverage
    ) {
      throw new Error(
        'Coverage shard collection failed. Tests, budgets, tiers and child capture must all pass. Inspect the coverage logs before retrying.',
      )
    }
    const executed = readShardExecutions(executionDir, {
      isolated: Boolean(plan.isolatedVitestArgs),
      planned,
    })
    for (let i = 0, { length } = reports; i < length; i += 1) {
      const report = reports[i]!
      const reportPath = path.join(artifactDir, report.path)
      const selected = selectShardCoverageReport(
        readFileSync(reportPath, 'utf8'),
        { root, inventory },
      )
      writeFileSync(reportPath, `${JSON.stringify(selected)}\n`)
    }
    return writeShardReceipt({
      root,
      artifactDir,
      inventory,
      shard,
      planned,
      executed,
      reports,
      status: 'passed',
      budgetPassed: true,
      childrenComplete: true,
    })
  } finally {
    if (previousEvents === undefined) {
      delete process.env['KEEL_COVER_MEASURE_EVENTS']
    } else {
      process.env['KEEL_COVER_MEASURE_EVENTS'] = previousEvents
    }
    if (previousEmptyPartitions === undefined) {
      delete process.env['KEEL_COVER_EMPTY_SHARD_PARTITIONS']
    } else {
      process.env['KEEL_COVER_EMPTY_SHARD_PARTITIONS'] =
        previousEmptyPartitions
    }
    if (previous === undefined) {
      delete process.env['KEEL_COVER_SHARD_REPORT_DIR']
    } else {
      process.env['KEEL_COVER_SHARD_REPORT_DIR'] = previous
    }
  }
}

function copyShardDiagnostics(artifactDir: string): void {
  const filenames = ['test-budget-report.json']
  for (const lane of ['fast', 'mid', 'slow']) {
    for (const suite of ['main', 'isolated']) {
      filenames.push(`suite.${lane}.${suite}.log`)
      filenames.push(`coverage-final.${lane}.${suite}.json`)
    }
  }
  for (let i = 0, { length } = filenames; i < length; i += 1) {
    const filename = filenames[i]!
    const source = path.join(COVERAGE_DIR, filename)
    if (existsSync(source)) {
      copyFileSync(source, path.join(artifactDir, filename))
    }
  }
}

function copyShardReports(
  artifactDir: string,
): Array<{ path: string; tier: string }> {
  const reports: Array<{ path: string; tier: string }> = []
  for (const tier of ['main', 'isolated', 'children']) {
    const filename = `coverage-final.${tier}.json`
    const source = path.join(COVERAGE_DIR, filename)
    if (existsSync(source)) {
      copyFileSync(source, path.join(artifactDir, filename))
      reports.push({ path: filename, tier })
    }
  }
  return reports
}

function readShardExecutions(
  executionDir: string,
  config: { isolated: boolean; planned: ShardTestIdentity[] },
): ShardTestIdentity[] {
  const executed: ShardTestIdentity[] = []
  for (const lane of ['fast', 'mid', 'slow']) {
    for (const suite of ['main', ...(config.isolated ? ['isolated'] : [])]) {
      const reportPath = path.join(executionDir, `${lane}-${suite}.json`)
      if (
        !existsSync(reportPath) &&
        !config.planned.some(
          identity => identity.lane === lane && identity.suite === suite,
        )
      ) {
        continue
      }
      const report = JSON.parse(
        readFileSync(reportPath, 'utf8'),
      ) as ShardExecutionReport
      if (
        report.version !== 1 ||
        report.status !== 'passed' ||
        !Array.isArray(report.executed)
      ) {
        throw new Error(
          'Coverage shard execution report is incomplete. Rerun the shard.',
        )
      }
      executed.push(...report.executed)
    }
  }
  return executed
}
