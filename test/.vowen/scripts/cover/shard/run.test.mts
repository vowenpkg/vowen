import assert from 'node:assert/strict'
import {
  existsSync,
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

import type { RunPlan } from '../../../../../.vowen/scripts/cover/execution.mts'
import type { ShardTestIdentity } from '../../../../../.vowen/scripts/cover/shard/paths.mts'

const HEAD_SHA = 'd'.repeat(40)
const OTHER_SHA = 'e'.repeat(40)

interface ShardRunMockState {
  buildResult: boolean
  budgetsPolicy: Record<string, unknown>
  coverageDir: string
  coverageScope: string | undefined
  discoverCalls: Array<{
    root: string
    configFile: string
    lane: string
    suite: string
    filters: string[] | undefined
  }>
  discoverResult: (params: {
    root: string
    configFile: string
    lane: string
    suite: string
  }) => { all: ShardTestIdentity[]; assigned: ShardTestIdentity[] }
  gitHeadResult: { status: number; stdout: string }
  repoRoot: string
  reservedHead: string | undefined
  restoreArtifactResult: boolean
  runAttemptsCalls: unknown[]
  runAttemptsHandler: (options: { artifactDir?: string }) => {
    suiteResults: { combined: { exitCode: number; timedOut: boolean } }
    captureIncomplete: boolean
    tierDropped: boolean
    conversionEmptyDespiteProfiles: boolean
    aggregateCoverage: Record<string, unknown> | undefined
  }
  runPlanResult: RunPlan
  setCoverageDir: (dir: string) => void
  setCoverageScope: (scope: string | undefined) => void
  setRepoRoot: (dir: string) => void
  sourceFiles: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.coverShardRunMocks')
const mockState: ShardRunMockState = {
  buildResult: false,
  budgetsPolicy: {},
  coverageDir: os.tmpdir(),
  coverageScope: undefined,
  discoverCalls: [],
  discoverResult: () => ({ all: [], assigned: [] }),
  gitHeadResult: { status: 0, stdout: `${HEAD_SHA}\n` },
  repoRoot: os.tmpdir(),
  reservedHead: undefined,
  restoreArtifactResult: false,
  runAttemptsCalls: [],
  runAttemptsHandler: () => ({
    suiteResults: { combined: { exitCode: 0, timedOut: false } },
    captureIncomplete: false,
    tierDropped: false,
    conversionEmptyDespiteProfiles: false,
    aggregateCoverage: { lines: '100.00' },
  }),
  runPlanResult: {
    runner: 'vitest',
    configErrors: [],
    mainVitestArgs: ['node', 'vitest'],
    isolatedVitestArgs: undefined,
  } as unknown as RunPlan,
  setCoverageDir: () => {},
  setCoverageScope: () => {},
  setRepoRoot: () => {},
  sourceFiles: ['src/a.mts'],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:shard-run-execution') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardRunMocks')]
          export async function buildWithSourceMaps() {
            return state.buildResult
          }
          export function resolveRunPlan() {
            return state.runPlanResult
          }
        `,
      }
    }
    if (url === 'mock:shard-run-cover-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardRunMocks')]
          export async function runCoverageAttempts(options) {
            state.runAttemptsCalls.push(options)
            return state.runAttemptsHandler(options)
          }
        `,
      }
    }
    if (url === 'mock:shard-run-test-budget') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function coverBudgetMs() {
            return 60_000
          }
        `,
      }
    }
    if (url === 'mock:shard-run-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardRunMocks')]
          export function gitSync() {
            return state.gitHeadResult
          }
        `,
      }
    }
    if (url === 'mock:shard-run-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardRunMocks')]
          export let COVERAGE_DIR = state.coverageDir
          export let REPO_ROOT = state.repoRoot
          state.setCoverageDir = dir => {
            COVERAGE_DIR = dir
            state.coverageDir = dir
          }
          state.setRepoRoot = dir => {
            REPO_ROOT = dir
            state.repoRoot = dir
          }
        `,
      }
    }
    if (url === 'mock:shard-run-scope') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardRunMocks')]
          export let COVERAGE_SCOPE = state.coverageScope
          state.setCoverageScope = scope => {
            COVERAGE_SCOPE = scope
            state.coverageScope = scope
          }
        `,
      }
    }
    if (url === 'mock:shard-run-budgets') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardRunMocks')]
          export function coverageRunBudgetMs(_policy, baseMs) {
            return baseMs
          }
          export function readCoverageBudgets() {
            return state.budgetsPolicy
          }
        `,
      }
    }
    if (url === 'mock:shard-run-discovery') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardRunMocks')]
          export async function discoverShardTests(config) {
            state.discoverCalls.push({
              root: config.root,
              configFile: config.configFile,
              lane: config.lane,
              suite: config.suite,
              filters: config.filters,
            })
            return state.discoverResult(config)
          }
        `,
      }
    }
    if (url === 'mock:shard-run-revision') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardRunMocks')]
          export function reservedCoverageHead() {
            return state.reservedHead
          }
        `,
      }
    }
    if (url === 'mock:shard-run-build-artifact') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardRunMocks')]
          export function restoreCoverageBuildArtifact() {
            return state.restoreArtifactResult
          }
        `,
      }
    }
    if (url === 'mock:shard-run-sources') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverShardRunMocks')]
          export function resolveShardCoverageSources() {
            return state.sourceFiles
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/cover/shard/run.mts')) {
      const mapping: Record<string, string> = {
        '../execution.mts': 'mock:shard-run-execution',
        '../run.mts': 'mock:shard-run-cover-run',
        '../../constants/test-budget.mts': 'mock:shard-run-test-budget',
        '../../git/exec.mts': 'mock:shard-run-git',
        '../../paths.mts': 'mock:shard-run-paths',
        '../scope.mts': 'mock:shard-run-scope',
        '../budget-allowances.mts': 'mock:shard-run-budgets',
        './discovery.mts': 'mock:shard-run-discovery',
        './revision.mts': 'mock:shard-run-revision',
        '../build-artifact.mts': 'mock:shard-run-build-artifact',
        './sources.mts': 'mock:shard-run-sources',
      }
      const target = mapping[specifier]
      if (target) {
        return { shortCircuit: true, url: target }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  collectCoverageShard,
  coverageShardHead,
  parseCoverageShardArgs,
  prepareShardInventory,
  resolveShardRunPlan,
} = await import('../../../../../.vowen/scripts/cover/shard/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function withEnv(
  t: test.TestContext,
  overrides: Record<string, string | undefined>,
): void {
  const previous = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key])
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

function makeCoverageEntry(filePath: string, hits: number) {
  return {
    path: filePath,
    statementMap: {
      '0': { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } },
    },
    fnMap: {
      '0': {
        name: 'fn',
        decl: { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } },
        loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } },
        line: 1,
      },
    },
    branchMap: {
      '0': {
        loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } },
        type: 'if',
        locations: [
          { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } },
          { start: { line: 1, column: 5 }, end: { line: 1, column: 10 } },
        ],
        line: 1,
      },
    },
    s: { '0': hits },
    f: { '0': hits },
    b: { '0': [hits, 0] },
  }
}

function setupWorkspace(t: test.TestContext): {
  root: string
  coverageDir: string
} {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-shard-run-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = path.join(base, 'repo')
  const coverageDir = path.join(base, 'coverage')
  mkdirSync(path.join(root, '.config/repo'), { recursive: true })
  mkdirSync(path.join(root, 'src'), { recursive: true })
  mkdirSync(path.join(root, 'test'), { recursive: true })
  mkdirSync(coverageDir, { recursive: true })
  writeFileSync(path.join(root, 'package.json'), '{"name":"fixture"}')
  writeFileSync(
    path.join(root, '.config/repo/vitest.config.mts'),
    'export {}\n',
  )
  writeFileSync(path.join(root, 'src/a.mts'), 'export const a = 1\n')
  writeFileSync(path.join(root, 'test/a.test.mts'), 'export {}\n')
  writeFileSync(path.join(root, 'test/b.test.mts'), 'export {}\n')

  mockState.setRepoRoot(root)
  mockState.setCoverageDir(coverageDir)
  mockState.setCoverageScope(undefined)
  mockState.buildResult = false
  mockState.restoreArtifactResult = false
  mockState.gitHeadResult = { status: 0, stdout: `${HEAD_SHA}\n` }
  mockState.reservedHead = undefined
  mockState.sourceFiles = ['src/a.mts']
  mockState.discoverCalls.length = 0
  mockState.runAttemptsCalls.length = 0
  mockState.runPlanResult = {
    runner: 'vitest',
    configErrors: [],
    mainVitestArgs: ['node', 'vitest'],
    isolatedVitestArgs: undefined,
  } as unknown as RunPlan
  mockState.discoverResult = () => ({ all: [], assigned: [] })
  mockState.runAttemptsHandler = () => ({
    suiteResults: { combined: { exitCode: 0, timedOut: false } },
    captureIncomplete: false,
    tierDropped: false,
    conversionEmptyDespiteProfiles: false,
    aggregateCoverage: { lines: '100.00' },
  })
  return { root, coverageDir }
}

test('parseCoverageShardArgs parses valid shard options and rejects invalid inputs', () => {
  assert.deepEqual(parseCoverageShardArgs(['--shard=1/4']), {
    index: 1,
    count: 4,
    forceFresh: false,
  })
  assert.deepEqual(parseCoverageShardArgs(['--force-fresh', '--shard=2/3']), {
    index: 2,
    count: 3,
    forceFresh: true,
  })

  for (const invalid of [
    [],
    ['--shard=1/2', '--shard=1/2'],
    ['--shard=1/2', '--unknown'],
    ['--shard=0/2'],
    ['--shard=01/2'],
    ['--shard=1/0'],
    ['--shard=3/2'],
    ['--shard=99999999999999999999/99999999999999999999'],
  ]) {
    assert.throws(
      () => parseCoverageShardArgs(invalid),
      /Invalid coverage shard arguments/u,
    )
  }
})

test('coverageShardHead validates git HEAD against workflow and reserved SHAs', t => {
  setupWorkspace(t)

  withEnv(t, {
    GITHUB_SHA: undefined,
    VOWEN_COVERAGE_SOURCE_SHA: undefined,
  })
  assert.equal(coverageShardHead('/tmp'), HEAD_SHA)

  withEnv(t, {
    GITHUB_SHA: HEAD_SHA,
    VOWEN_COVERAGE_SOURCE_SHA: HEAD_SHA,
  })
  assert.equal(coverageShardHead('/tmp'), HEAD_SHA)

  withEnv(t, {
    GITHUB_SHA: OTHER_SHA,
    VOWEN_COVERAGE_SOURCE_SHA: undefined,
  })
  mockState.reservedHead = HEAD_SHA
  assert.equal(coverageShardHead('/tmp'), HEAD_SHA)

  mockState.reservedHead = undefined
  assert.throws(
    () => coverageShardHead('/tmp'),
    /Coverage shard revision mismatch/u,
  )

  withEnv(t, {
    GITHUB_SHA: undefined,
    VOWEN_COVERAGE_SOURCE_SHA: 'invalid-sha',
  })
  assert.throws(
    () => coverageShardHead('/tmp'),
    /Coverage shard revision mismatch/u,
  )

  mockState.gitHeadResult = { status: 1, stdout: `${HEAD_SHA}\n` }
  withEnv(t, {
    GITHUB_SHA: undefined,
    VOWEN_COVERAGE_SOURCE_SHA: undefined,
  })
  assert.throws(
    () => coverageShardHead('/tmp'),
    /Coverage shard revision mismatch/u,
  )

  mockState.gitHeadResult = { status: 0, stdout: 'short\n' }
  assert.throws(
    () => coverageShardHead('/tmp'),
    /Coverage shard revision mismatch/u,
  )
})

test('resolveShardRunPlan enforces unscoped vitest plan and preserves process.argv', t => {
  setupWorkspace(t)
  const originalArgv = process.argv
  process.argv = ['node', 'script.mts', '--extra']
  t.after(() => {
    process.argv = originalArgv
  })

  withEnv(t, {
    VOWEN_LANE: undefined,
    VOWEN_COVER_LANE: undefined,
  })

  mockState.setCoverageScope('fast')
  assert.throws(
    () => resolveShardRunPlan('/tmp'),
    /Coverage shards require all speed lanes/u,
  )
  mockState.setCoverageScope(undefined)

  withEnv(t, { VOWEN_LANE: 'fast', VOWEN_COVER_LANE: undefined })
  assert.throws(
    () => resolveShardRunPlan('/tmp'),
    /Coverage shards require all speed lanes/u,
  )

  withEnv(t, { VOWEN_LANE: undefined, VOWEN_COVER_LANE: 'mid' })
  assert.throws(
    () => resolveShardRunPlan('/tmp'),
    /Coverage shards require all speed lanes/u,
  )

  withEnv(t, { VOWEN_LANE: undefined, VOWEN_COVER_LANE: undefined })
  mockState.runPlanResult = {
    runner: 'node-test',
    configErrors: [],
    mainVitestArgs: ['node', 'vitest'],
    isolatedVitestArgs: undefined,
  } as unknown as RunPlan
  assert.throws(
    () => resolveShardRunPlan('/tmp'),
    /Coverage shards require a valid Vitest coverage configuration/u,
  )
  assert.deepEqual(process.argv, ['node', 'script.mts', '--extra'])

  mockState.runPlanResult = {
    runner: 'vitest',
    configErrors: ['bad config'],
    mainVitestArgs: ['node', 'vitest'],
    isolatedVitestArgs: undefined,
  } as unknown as RunPlan
  assert.throws(
    () => resolveShardRunPlan('/tmp'),
    /Coverage shards require a valid Vitest coverage configuration/u,
  )

  const expectedPlan: RunPlan = {
    runner: 'vitest',
    configErrors: [],
    mainVitestArgs: ['node', 'vitest'],
    isolatedVitestArgs: [
      'node',
      'vitest',
      '--config=.config/repo/vitest.config.mts',
    ],
  } as unknown as RunPlan
  mockState.runPlanResult = expectedPlan
  assert.equal(resolveShardRunPlan('/tmp'), expectedPlan)
  assert.deepEqual(process.argv, ['node', 'script.mts', '--extra'])
})

test('prepareShardInventory discovers suites, handles config fallback, and restores env', async t => {
  const { root } = setupWorkspace(t)
  withEnv(t, {
    COVERAGE: undefined,
    VOWEN_LANE: undefined,
    GITHUB_SHA: undefined,
    VOWEN_COVERAGE_SOURCE_SHA: undefined,
  })
  mockState.discoverResult = ({ lane, suite }) => {
    if (lane === 'fast' && suite === 'main') {
      const id: ShardTestIdentity = {
        lane,
        suite,
        project: 'unit',
        pool: 'threads',
        file: 'test/a.test.mts',
      }
      return { all: [id], assigned: [id] }
    }
    return { all: [], assigned: [] }
  }
  const plan = {
    runner: 'vitest',
    configErrors: [],
    mainVitestArgs: ['node', 'vitest'],
    isolatedVitestArgs: undefined,
  } as unknown as RunPlan

  const result = await prepareShardInventory(root, plan)
  assert.equal(result.planned.length, 1)
  assert.equal(result.inventory.expected.length, 1)
  assert.equal(process.env['COVERAGE'], undefined)
  assert.equal(process.env['VOWEN_LANE'], undefined)
  assert.equal(mockState.discoverCalls.length, 3)
  assert.equal(
    mockState.discoverCalls[0]?.configFile,
    '.config/repo/vitest.config.mts',
  )

  withEnv(t, {
    COVERAGE: '0',
    VOWEN_LANE: 'slow',
  })
  // Note: restore env vars to verify defined branch in finally
  mockState.discoverCalls.length = 0
  writeFileSync(path.join(root, '.config/repo/custom.mts'), 'export {}\n')
  const planWithIsolated = {
    runner: 'vitest',
    configErrors: [],
    mainVitestArgs: ['node', 'vitest', '--config=.config/repo/custom.mts'],
    isolatedVitestArgs: ['node', 'vitest', '--config=.config/repo/custom.mts'],
  } as unknown as RunPlan
  // Call prepareShardInventory directly (COVERAGE/VOWEN_LANE are restored to '0'/'slow')
  await prepareShardInventory(root, planWithIsolated, { index: 1, count: 2 })
  assert.equal(process.env['COVERAGE'], '0')
  assert.equal(process.env['VOWEN_LANE'], 'slow')
  assert.equal(mockState.discoverCalls.length, 6)
  assert.equal(
    mockState.discoverCalls[0]?.configFile,
    '.config/repo/custom.mts',
  )
})

test('collectCoverageShard runs suites, filters reports, writes receipt, and reuses cached shard', async t => {
  const { root, coverageDir } = setupWorkspace(t)
  withEnv(t, {
    COVERAGE: undefined,
    VOWEN_LANE: undefined,
    VOWEN_COVER_LANE: undefined,
    GITHUB_SHA: undefined,
    VOWEN_COVERAGE_SOURCE_SHA: undefined,
    VOWEN_COVERAGE_FORCE_FRESH: undefined,
    VOWEN_COVERAGE_BUILD_ARTIFACT: undefined,
    VOWEN_COVER_SHARD_REPORT_DIR: 'prev-dir',
    VOWEN_COVER_EMPTY_SHARD_PARTITIONS: 'prev-empty',
    VOWEN_COVER_MEASURE_EVENTS: 'prev-events',
  })

  mockState.runPlanResult = {
    runner: 'vitest',
    configErrors: [],
    mainVitestArgs: ['node', 'vitest'],
    isolatedVitestArgs: ['node', 'vitest'],
  } as unknown as RunPlan

  const testMain: ShardTestIdentity = {
    lane: 'fast',
    suite: 'main',
    project: 'unit',
    pool: 'threads',
    file: 'test/a.test.mts',
  }
  const testIso: ShardTestIdentity = {
    lane: 'mid',
    suite: 'isolated',
    project: 'iso',
    pool: 'forks',
    file: 'test/b.test.mts',
  }
  mockState.discoverResult = ({ lane, suite }) => {
    if (lane === 'fast' && suite === 'main') {
      return { all: [testMain], assigned: [testMain] }
    }
    if (lane === 'mid' && suite === 'isolated') {
      return { all: [testIso], assigned: [testIso] }
    }
    return { all: [], assigned: [] }
  }

  mockState.runAttemptsHandler = () => {
    const execDir = process.env['VOWEN_COVER_SHARD_REPORT_DIR']!
    mkdirSync(execDir, { recursive: true })
    writeFileSync(
      path.join(execDir, 'fast-main.json'),
      JSON.stringify({ version: 1, status: 'passed', executed: [testMain] }),
    )
    writeFileSync(
      path.join(execDir, 'mid-isolated.json'),
      JSON.stringify({ version: 1, status: 'passed', executed: [testIso] }),
    )
    writeFileSync(
      path.join(coverageDir, 'coverage-final.main.json'),
      JSON.stringify({
        [path.join(root, 'src/a.mts')]: makeCoverageEntry(
          path.join(root, 'src/a.mts'),
          1,
        ),
        [path.join(root, 'src/untracked.mts')]: makeCoverageEntry(
          path.join(root, 'src/untracked.mts'),
          1,
        ),
      }),
    )
    writeFileSync(
      path.join(coverageDir, 'coverage-final.isolated.json'),
      JSON.stringify({
        [path.join(root, 'src/a.mts')]: makeCoverageEntry(
          path.join(root, 'src/a.mts'),
          2,
        ),
      }),
    )
    writeFileSync(path.join(coverageDir, 'test-budget-report.json'), '{}')
    writeFileSync(path.join(coverageDir, 'suite.fast.main.log'), 'ok\n')
    return {
      suiteResults: { combined: { exitCode: 0, timedOut: false } },
      captureIncomplete: false,
      tierDropped: false,
      conversionEmptyDespiteProfiles: false,
      aggregateCoverage: { lines: '100.00' },
    }
  }

  const receiptPath = await collectCoverageShard({ index: 1, count: 2 })
  assert.equal(
    receiptPath,
    path.join(root, '.cache/vowen/coverage-shards/1/receipt.json'),
  )
  assert.equal(process.env['VOWEN_COVER_SHARD_REPORT_DIR'], 'prev-dir')
  assert.equal(process.env['VOWEN_COVER_EMPTY_SHARD_PARTITIONS'], 'prev-empty')
  assert.equal(process.env['VOWEN_COVER_MEASURE_EVENTS'], 'prev-events')
  const filteredMain = JSON.parse(
    readFileSync(
      path.join(
        root,
        '.cache/vowen/coverage-shards/1/coverage-final.main.json',
      ),
      'utf8',
    ),
  )
  assert.deepEqual(Object.keys(filteredMain), [path.join(root, 'src/a.mts')])
  assert.equal(
    existsSync(
      path.join(root, '.cache/vowen/coverage-shards/1/test-budget-report.json'),
    ),
    true,
  )

  mockState.runAttemptsCalls.length = 0
  const reusedPath = await collectCoverageShard({ index: 1, count: 2 })
  assert.equal(reusedPath, receiptPath)
  assert.equal(mockState.runAttemptsCalls.length, 0)
  const reuseMetadata = JSON.parse(
    readFileSync(
      path.join(root, '.cache/vowen/coverage-shards/1/reuse.json'),
      'utf8',
    ),
  )
  assert.equal(reuseMetadata.status, 'reused')

  withEnv(t, {
    VOWEN_COVERAGE_FORCE_FRESH: '1',
    VOWEN_COVERAGE_BUILD_ARTIFACT: 'artifact.tar.gz',
    VOWEN_COVER_SHARD_REPORT_DIR: undefined,
    VOWEN_COVER_EMPTY_SHARD_PARTITIONS: undefined,
    VOWEN_COVER_MEASURE_EVENTS: undefined,
  })
  mockState.restoreArtifactResult = true
  mockState.buildResult = true
  await collectCoverageShard({ index: 1, count: 2 })
  assert.equal(mockState.runAttemptsCalls.length, 1)
  assert.equal(process.env['VOWEN_COVER_SHARD_REPORT_DIR'], undefined)
  assert.equal(process.env['VOWEN_COVER_EMPTY_SHARD_PARTITIONS'], undefined)
  assert.equal(process.env['VOWEN_COVER_MEASURE_EVENTS'], undefined)
})

test('collectCoverageShard rejects build failures, attempt failures, and incomplete execution reports', async t => {
  setupWorkspace(t)
  withEnv(t, {
    COVERAGE: undefined,
    VOWEN_LANE: undefined,
    VOWEN_COVER_LANE: undefined,
    GITHUB_SHA: undefined,
    VOWEN_COVERAGE_SOURCE_SHA: undefined,
    VOWEN_COVERAGE_FORCE_FRESH: undefined,
    VOWEN_COVERAGE_BUILD_ARTIFACT: undefined,
  })

  mockState.buildResult = true
  await assert.rejects(
    () => collectCoverageShard({ index: 1, count: 1, forceFresh: true }),
    /Coverage shard build failed/u,
  )

  mockState.buildResult = false
  for (const failure of [
    {
      suiteResults: { combined: { exitCode: 1, timedOut: false } },
      captureIncomplete: false,
      tierDropped: false,
      conversionEmptyDespiteProfiles: false,
      aggregateCoverage: { lines: '100.00' },
    },
    {
      suiteResults: { combined: { exitCode: 0, timedOut: true } },
      captureIncomplete: false,
      tierDropped: false,
      conversionEmptyDespiteProfiles: false,
      aggregateCoverage: { lines: '100.00' },
    },
    {
      suiteResults: { combined: { exitCode: 0, timedOut: false } },
      captureIncomplete: true,
      tierDropped: false,
      conversionEmptyDespiteProfiles: false,
      aggregateCoverage: { lines: '100.00' },
    },
    {
      suiteResults: { combined: { exitCode: 0, timedOut: false } },
      captureIncomplete: false,
      tierDropped: true,
      conversionEmptyDespiteProfiles: false,
      aggregateCoverage: { lines: '100.00' },
    },
    {
      suiteResults: { combined: { exitCode: 0, timedOut: false } },
      captureIncomplete: false,
      tierDropped: false,
      conversionEmptyDespiteProfiles: true,
      aggregateCoverage: { lines: '100.00' },
    },
    {
      suiteResults: { combined: { exitCode: 0, timedOut: false } },
      captureIncomplete: false,
      tierDropped: false,
      conversionEmptyDespiteProfiles: false,
      aggregateCoverage: undefined,
    },
  ]) {
    mockState.runAttemptsHandler = () => failure
    await assert.rejects(
      () => collectCoverageShard({ index: 1, count: 1, forceFresh: true }),
      /Coverage shard collection failed/u,
    )
  }

  mockState.runAttemptsHandler = () => {
    const execDir = process.env['VOWEN_COVER_SHARD_REPORT_DIR']!
    mkdirSync(execDir, { recursive: true })
    writeFileSync(
      path.join(execDir, 'fast-main.json'),
      JSON.stringify({ version: 2, status: 'passed', executed: [] }),
    )
    return {
      suiteResults: { combined: { exitCode: 0, timedOut: false } },
      captureIncomplete: false,
      tierDropped: false,
      conversionEmptyDespiteProfiles: false,
      aggregateCoverage: { lines: '100.00' },
    }
  }
  await assert.rejects(
    () => collectCoverageShard({ index: 1, count: 1, forceFresh: true }),
    /Coverage shard execution report is incomplete/u,
  )

  const testMain: ShardTestIdentity = {
    lane: 'fast',
    suite: 'main',
    project: 'unit',
    pool: 'threads',
    file: 'test/a.test.mts',
  }
  mockState.discoverResult = ({ lane, suite }) =>
    lane === 'fast' && suite === 'main'
      ? { all: [testMain], assigned: [testMain] }
      : { all: [], assigned: [] }
  mockState.runAttemptsHandler = () => ({
    suiteResults: { combined: { exitCode: 0, timedOut: false } },
    captureIncomplete: false,
    tierDropped: false,
    conversionEmptyDespiteProfiles: false,
    aggregateCoverage: { lines: '100.00' },
  })
  await assert.rejects(
    () => collectCoverageShard({ index: 1, count: 1, forceFresh: true }),
    /ENOENT/u,
  )
})
