import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { getScriptLogger } from '../../process/script-output.mts'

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
import { shardBytesHash } from './inventory.mts'
import { recordTypeCoverageResult } from '../types/report.mts'

const logger = getScriptLogger()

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

export function coverageShardReuseSummary(config: {
  root: string
  count: number
  sourceHead: string
}): Array<{
  index: number
  status: 'executed' | 'reused'
  originalHead?: string
  reusedAt?: string
}> {
  return [...Array<number>(config.count).keys()].map(offset => {
    const index = offset + 1
    const directory = path.join(
      config.root,
      '.cache/vowen/coverage-shards',
      String(index),
    )
    const receiptPath = path.join(directory, 'receipt.json')
    const reusePath = path.join(directory, 'reuse.json')
    if (!existsSync(reusePath)) return { index, status: 'executed' }
    const marker = JSON.parse(readFileSync(reusePath, 'utf8')) as Record<
      string,
      unknown
    >
    const receiptHash = shardBytesHash(readFileSync(receiptPath))
    const shard = marker['shard'] as
      | { index?: unknown; count?: unknown }
      | undefined
    if (
      marker['schemaVersion'] !== 1 ||
      marker['status'] !== 'reused' ||
      marker['sourceHead'] !== config.sourceHead ||
      marker['receiptSha256'] !== receiptHash ||
      !shard ||
      shard.index !== index ||
      shard.count !== config.count ||
      typeof marker['reusedAt'] !== 'string'
    ) {
      throw new Error(
        `Invalid reused coverage shard marker for shard ${index}. Rerun that shard.`,
      )
    }
    return {
      index,
      status: 'reused',
      originalHead: config.sourceHead,
      reusedAt: marker['reusedAt'] as string,
    }
  })
}

export async function aggregateCoverageShards(count: number): Promise<number> {
  const startedAt = Date.now()
  const root = REPO_ROOT
  const plan = resolveShardRunPlan(root)
  coverageShardHead(root)
  const sharedBuild = process.env['VOWEN_COVERAGE_BUILD_ARTIFACT']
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
  const reuseSummary = coverageShardReuseSummary({
    root,
    count,
    sourceHead: inventory.head,
  })
  if (existsSync(COVERAGE_DIR)) {
    strictDeleteSync(COVERAGE_DIR, { base: path.dirname(COVERAGE_DIR) })
  }
  mkdirSync(COVERAGE_DIR, { recursive: true })
  writeFileSync(
    path.join(COVERAGE_DIR, 'coverage-reuse.json'),
    `${JSON.stringify({ generatedAt: new Date().toISOString(), shards: reuseSummary }, null, 2)}\n`,
  )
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
