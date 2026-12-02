import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { shardBytesHash } from '../../../../../.vowen/scripts/cover/shard/inventory.mts'

const TEMP_ROOT = mkdtempSync(path.join(os.tmpdir(), 'vowen-shard-gate-'))
const TEMP_COVERAGE_DIR = path.join(TEMP_ROOT, 'coverage')

interface GateMockState {
  aggregateResult: unknown
  applyExitCode: number
  applyCalls: unknown[]
  budgetPolicy: unknown
  buildExitCode: number
  buildCalls: string[]
  deleteCalls: Array<{ target: string; options: unknown }>
  head: string
  infoLogs: string[]
  inventoryHead: string
  mergeCalls: unknown[]
  plan: {
    typeCoverageArgs: string[]
    coverConfig: {
      thresholds: Record<string, number>
      groupThresholds: Record<string, unknown>
      cumulativeCoverageThreshold: number
    }
  }
  restoreResult: boolean
  restoreCalls: Array<{ root: string; artifact: string }>
  runQuietResult: { exitCode: number; stdout: string; stderr: string }
  typeResult: { exitCode: number; percent: number }
  validatedCoverageByTier: Record<string, Record<string, unknown>>
  validateCalls: unknown[]
}

const MOCK_KEY = Symbol.for('vowen.test.coverShardGateMocks')
const mockState: GateMockState = {
  aggregateResult: { total: { lines: { pct: 100 } } },
  applyExitCode: 0,
  applyCalls: [],
  budgetPolicy: { lanes: {} },
  buildExitCode: 0,
  buildCalls: [],
  deleteCalls: [],
  head: 'a'.repeat(40),
  infoLogs: [],
  inventoryHead: 'a'.repeat(40),
  mergeCalls: [],
  plan: {
    typeCoverageArgs: ['--type-check'],
    coverConfig: {
      thresholds: { lines: 99 },
      groupThresholds: {},
      cumulativeCoverageThreshold: 99,
    },
  },
  restoreResult: false,
  restoreCalls: [],
  runQuietResult: { exitCode: 0, stdout: '100%', stderr: '' },
  typeResult: { exitCode: 0, percent: 100 },
  validatedCoverageByTier: { shared: { 'src/a.mts': { path: 'src/a.mts' } } },
  validateCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gate-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardGateMocks')]
          export function getScriptLogger() {
            return {
              info(msg) { state.infoLogs.push(msg) },
            }
          }
        `,
      }
    }
    if (url === 'mock:gate-execution') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardGateMocks')]
          export async function buildWithSourceMaps(root) {
            state.buildCalls.push(root)
            return state.buildExitCode
          }
        `,
      }
    }
    if (url === 'mock:gate-build-artifact') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardGateMocks')]
          export function restoreCoverageBuildArtifact(root, artifact) {
            state.restoreCalls.push({ root, artifact })
            return state.restoreResult
          }
        `,
      }
    }
    if (url === 'mock:gate-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardGateMocks')]
          export async function runQuiet() {
            return state.runQuietResult
          }
          export async function applyCoverageGates(options) {
            state.applyCalls.push(options)
            return state.applyExitCode
          }
        `,
      }
    }
    if (url === 'mock:gate-strict') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardGateMocks')]
          export function strictDeleteSync(target, options) {
            state.deleteCalls.push({ target, options })
          }
        `,
      }
    }
    if (url === 'mock:gate-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const COVERAGE_DIR = ${JSON.stringify(TEMP_COVERAGE_DIR)}
          export const REPO_ROOT = ${JSON.stringify(TEMP_ROOT)}
        `,
      }
    }
    if (url === 'mock:gate-coverage-merge') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardGateMocks')]
          export async function mergeCoverageFinal(options) {
            state.mergeCalls.push(options)
            return state.aggregateResult
          }
        `,
      }
    }
    if (url === 'mock:gate-budgets') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardGateMocks')]
          export function readCoverageBudgets() {
            return state.budgetPolicy
          }
        `,
      }
    }
    if (url === 'mock:gate-shard-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardGateMocks')]
          export function resolveShardRunPlan() {
            return state.plan
          }
          export function coverageShardHead() {
            return state.head
          }
          export async function prepareShardInventory() {
            return { inventory: { head: state.inventoryHead } }
          }
        `,
      }
    }
    if (url === 'mock:gate-shards') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardGateMocks')]
          export function validateShardReceipts(options) {
            state.validateCalls.push(options)
            return { coverageByTier: state.validatedCoverageByTier }
          }
        `,
      }
    }
    if (url === 'mock:gate-type-report') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardGateMocks')]
          export function recordTypeCoverageResult() {
            return state.typeResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/cover/shard/gate.mts')) {
      const map: Record<string, string> = {
        '../../process/script-output.mts': 'mock:gate-script-output',
        '../execution.mts': 'mock:gate-execution',
        '../build-artifact.mts': 'mock:gate-build-artifact',
        '../run.mts': 'mock:gate-run',
        '../../fs/strict.mts': 'mock:gate-strict',
        '../../paths.mts': 'mock:gate-paths',
        '../../util/coverage-merge.mts': 'mock:gate-coverage-merge',
        '../budget-allowances.mts': 'mock:gate-budgets',
        './run.mts': 'mock:gate-shard-run',
        '../shards.mts': 'mock:gate-shards',
        '../types/report.mts': 'mock:gate-type-report',
      }
      const mapped = map[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  aggregateCoverageShards,
  coverageShardReuseSummary,
  parseCoverageAggregateArgs,
} = await import('../../../../../.vowen/scripts/cover/shard/gate.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(TEMP_ROOT, { recursive: true, force: true })
})

function resetGateState(t: test.TestContext): void {
  const prevArtifact = process.env['VOWEN_COVERAGE_BUILD_ARTIFACT']
  t.after(() => {
    rmSync(path.join(TEMP_ROOT, '.cache'), { recursive: true, force: true })
    rmSync(TEMP_COVERAGE_DIR, { recursive: true, force: true })
    if (prevArtifact === undefined) {
      delete process.env['VOWEN_COVERAGE_BUILD_ARTIFACT']
    } else {
      process.env['VOWEN_COVERAGE_BUILD_ARTIFACT'] = prevArtifact
    }
  })
  mockState.aggregateResult = { total: { lines: { pct: 100 } } }
  mockState.applyExitCode = 0
  mockState.applyCalls.length = 0
  mockState.buildExitCode = 0
  mockState.buildCalls.length = 0
  mockState.deleteCalls.length = 0
  mockState.infoLogs.length = 0
  mockState.mergeCalls.length = 0
  mockState.restoreResult = false
  mockState.restoreCalls.length = 0
  mockState.validateCalls.length = 0
  mockState.validatedCoverageByTier = {
    shared: { 'src/a.mts': { path: 'src/a.mts' } },
  }
}

function writeReuseShard(
  root: string,
  index: number,
  markerOverrides: Record<string, unknown> = {},
): void {
  const dir = path.join(root, '.cache/vowen/coverage-shards', String(index))
  mkdirSync(dir, { recursive: true })
  const receiptBytes = Buffer.from(`receipt-${index}`)
  writeFileSync(path.join(dir, 'receipt.json'), receiptBytes)
  const marker = {
    schemaVersion: 1,
    status: 'reused',
    sourceHead: 'a'.repeat(40),
    receiptSha256: shardBytesHash(receiptBytes),
    shard: { index, count: 2 },
    reusedAt: '2026-11-29T00:00:00.000Z',
    ...markerOverrides,
  }
  writeFileSync(path.join(dir, 'reuse.json'), JSON.stringify(marker))
}

test('parseCoverageAggregateArgs parses positive shard counts and rejects invalid arguments', () => {
  assert.equal(parseCoverageAggregateArgs(['--shards=1']), 1)
  assert.equal(parseCoverageAggregateArgs(['--shards=12']), 12)

  for (const invalid of [
    [],
    ['--shards=0'],
    ['--shards=02'],
    ['--shards=999999999999999999999'],
    ['--shards=2', '--extra'],
    ['--collect=2'],
  ]) {
    assert.throws(
      () => parseCoverageAggregateArgs(invalid),
      /Invalid coverage aggregate arguments\./u,
    )
  }
})

test('coverageShardReuseSummary distinguishes executed and reused shards and rejects invalid markers', t => {
  resetGateState(t)
  const sourceHead = 'a'.repeat(40)
  writeReuseShard(TEMP_ROOT, 2)

  assert.deepEqual(
    coverageShardReuseSummary({ root: TEMP_ROOT, count: 2, sourceHead }),
    [
      { index: 1, status: 'executed' },
      {
        index: 2,
        status: 'reused',
        originalHead: sourceHead,
        reusedAt: '2026-11-29T00:00:00.000Z',
      },
    ],
  )

  for (const badOverrides of [
    { schemaVersion: 2 },
    { status: 'executed' },
    { sourceHead: 'b'.repeat(40) },
    { receiptSha256: 'deadbeef' },
    { shard: { index: 1, count: 2 } },
    { shard: { index: 2, count: 3 } },
    { shard: undefined },
    { reusedAt: 123 },
  ]) {
    writeReuseShard(TEMP_ROOT, 2, badOverrides)
    assert.throws(
      () =>
        coverageShardReuseSummary({ root: TEMP_ROOT, count: 2, sourceHead }),
      /Invalid reused coverage shard marker for shard 2\./u,
    )
  }
})

test('aggregateCoverageShards restores shared build, writes reports, fires interval logs, and applies gates', async t => {
  resetGateState(t)
  mkdirSync(TEMP_COVERAGE_DIR, { recursive: true })
  process.env['VOWEN_COVERAGE_BUILD_ARTIFACT'] = 'build.tgz'
  mockState.restoreResult = true
  mockState.applyExitCode = 7

  t.mock.method(globalThis, 'setInterval', ((fn: () => void) => {
    fn()
    return 1 as unknown as ReturnType<typeof setInterval>
  }) as typeof setInterval)
  t.mock.method(globalThis, 'clearInterval', (() => {}) as typeof clearInterval)

  const exitCode = await aggregateCoverageShards(2)

  assert.equal(exitCode, 7)
  assert.deepEqual(mockState.restoreCalls, [
    { root: TEMP_ROOT, artifact: 'build.tgz' },
  ])
  assert.deepEqual(mockState.buildCalls, [])
  assert.deepEqual(mockState.deleteCalls, [
    { target: TEMP_COVERAGE_DIR, options: { base: TEMP_ROOT } },
  ])
  assert.equal(mockState.applyCalls.length, 1)
  assert.equal(
    JSON.parse(
      readFileSync(path.join(TEMP_COVERAGE_DIR, 'coverage-reuse.json'), 'utf8'),
    ).shards.length,
    2,
  )
  assert.deepEqual(
    JSON.parse(
      readFileSync(
        path.join(TEMP_COVERAGE_DIR, 'coverage-final.shared.json'),
        'utf8',
      ),
    ),
    mockState.validatedCoverageByTier['shared'],
  )
  assert.ok(
    mockState.infoLogs.some(msg => msg.includes('discovering test inventory')),
  )
  assert.ok(
    mockState.infoLogs.some(msg => msg.includes('running native coverage')),
  )
})

test('aggregateCoverageShards builds from source when restore misses and throws on build or merge failure', async t => {
  resetGateState(t)
  delete process.env['VOWEN_COVERAGE_BUILD_ARTIFACT']

  mockState.buildExitCode = 1
  await assert.rejects(
    () => aggregateCoverageShards(1),
    /Coverage aggregate build failed\./u,
  )

  mockState.buildExitCode = 0
  mockState.aggregateResult = undefined
  await assert.rejects(
    () => aggregateCoverageShards(1),
    /Coverage aggregate is unavailable\./u,
  )
  assert.deepEqual(mockState.deleteCalls, [])
})
