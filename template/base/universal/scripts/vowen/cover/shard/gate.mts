import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { buildWithSourceMaps } from '../execution.mts'
import { restoreCoverageBuildArtifact } from '../build-artifact.mts'
import { applyCoverageGates, runQuiet } from '../run.mts'
import { strictDeleteSync } from '../../fs/strict.mts'
import { COVERAGE_DIR, REPO_ROOT } from '../../paths.mts'
import { mergeCoverageFinal } from '../../util/coverage-merge.mts'
import { readCoverageBudgets } from '../budget-allowances.mts'
import {
  coverageShardHead,
  prepareShardInventory,
  resolveShardRunPlan,
} from './run.mts'
import { validateShardReceipts } from '../shards.mts'
import { recordTypeCoverageResult } from '../types/report.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

const logger = getDefaultLogger()

function logAggregatePhase(phase: string, startedAt: number): void {
  const elapsedMs = Date.now() - startedAt
  const rssMiB = Math.round(process.memoryUsage().rss / 1024 / 1024)
  logger.info(
    `Coverage aggregate: ${phase}; ${elapsedMs} ms; ${rssMiB} MiB RSS.`,
  )
}

export function parseCoverageAggregateArgs(args: readonly string[]): number {
  const match =
    args.length === 1 ? /^--shards=([1-9]\d*)$/u.exec(args[0] ?? '') : undefined
  const count = Number(match?.[1])
  if (!Number.isSafeInteger(count)) {
    throw new Error(
      'Invalid coverage aggregate arguments. Expected --shards=count with a positive safe integer. Download every configured shard artifact before running the gate.',
    )
  }
  return count
}

export async function aggregateCoverageShards(count: number): Promise<number> {
  const startedAt = Date.now()
  const root = REPO_ROOT
  const plan = resolveShardRunPlan(root)
  coverageShardHead(root)
  const sharedBuild = getEnvValue('KEEL_COVERAGE_BUILD_ARTIFACT')
  logAggregatePhase('restoring build artifacts', startedAt)
  const restored = sharedBuild
    ? restoreCoverageBuildArtifact(root, sharedBuild)
    : false
  if (!restored && (await buildWithSourceMaps(root))) {
    throw new Error(
      'Coverage aggregate build failed. Fix the build before validating coverage.',
    )
  }
  logAggregatePhase('discovering test inventory', startedAt)
  const inventoryPulse = setInterval(
    () => logAggregatePhase('discovering test inventory', startedAt),
    15_000,
  )
  const { inventory } = await prepareShardInventory(root, plan).finally(() =>
    clearInterval(inventoryPulse),
  )
  logAggregatePhase('validating shard receipts', startedAt)
  const validated = validateShardReceipts({
    root,
    inventory,
    shardCount: count,
    receiptPaths: [...Array<number>(count).keys()].map(index =>
      path.join(
        root,
        '.cache/vowen/coverage-shards',
        String(index + 1),
        'receipt.json',
      ),
    ),
  })
  if (existsSync(COVERAGE_DIR)) {
    strictDeleteSync(COVERAGE_DIR, { base: path.dirname(COVERAGE_DIR) })
  }
  mkdirSync(COVERAGE_DIR, { recursive: true })
  for (const [tier, coverage] of Object.entries(validated.coverageByTier)) {
    writeFileSync(
      path.join(COVERAGE_DIR, `coverage-final.${tier}.json`),
      JSON.stringify(coverage),
    )
  }
  logAggregatePhase('merging coverage reports', startedAt)
  const aggregate = await mergeCoverageFinal({
    rootPath: root,
    reportDir: COVERAGE_DIR,
    expectedTiers: ['shared'],
    logger,
  })
  if (!aggregate) {
    throw new Error(
      'Coverage aggregate is unavailable. Inspect validated shard coverage before retrying.',
    )
  }
  logAggregatePhase('measuring type coverage', startedAt)
  const type = recordTypeCoverageResult({
    result: await runQuiet(plan.typeCoverageArgs, { cwd: root }),
    reportDir: COVERAGE_DIR,
    aggregate,
  })
  logAggregatePhase('running native coverage', startedAt)
  const nativePulse = setInterval(
    () => logAggregatePhase('running native coverage', startedAt),
    15_000,
  )
  try {
    return await applyCoverageGates({
      budgetPolicy: readCoverageBudgets(root),
      aggregate,
      combinedOutput: '',
      mainOutput: '',
      exitCode: type.exitCode,
      showDetail: true,
      thresholds: plan.coverConfig.thresholds,
      groupThresholds: plan.coverConfig.groupThresholds,
      cumulativeCoverageThreshold: plan.coverConfig.cumulativeCoverageThreshold,
      typeCoveragePercent: type.percent,
    })
  } finally {
    clearInterval(nativePulse)
  }
}
