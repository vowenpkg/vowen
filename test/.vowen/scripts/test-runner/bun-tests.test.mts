import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as BunTestsModule from '../../../../.vowen/scripts/test-runner/bun-tests.mts'

interface EnsureToolResult {
  available: boolean
  binPath: string | undefined
  error?: string | undefined
}

interface SpawnSyncResult {
  error?: Error | undefined
  status: number | null
  stderr?: string | undefined
  stdout?: string | undefined
}

interface MockState {
  ensureToolCalls: Array<{ name: string; options: Record<string, unknown> }>
  ensureToolImpl?:
    | ((
        name: string,
        options: Record<string, unknown>,
      ) => Promise<EnsureToolResult>)
    | undefined
  spawnSyncCalls: Array<{
    args: string[]
    cmd: string
    options: Record<string, unknown>
  }>
  spawnSyncImpl?:
    | ((
        cmd: string,
        args: readonly string[],
        options: Record<string, unknown>,
      ) => SpawnSyncResult)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.test-runner.bun-tests.test.mocks')
const mockState: MockState = {
  ensureToolCalls: [],
  spawnSyncCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const BUN_TESTS_PATH = path.join(SCRIPTS_DIR, 'test-runner/bun-tests.mts')
const BUN_TESTS_URL = pathToFileURL(BUN_TESTS_PATH).href
const MANAGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'external-tools/manager.mts'),
).href
const CHILD_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href

const MOCK_MANAGER_URL = 'mock:bun-tests-manager?bun-tests-test=1'
const MOCK_CHILD_URL = 'mock:bun-tests-child?bun-tests-test=1'

registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_MANAGER_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
import * as real from '${MANAGER_URL}'
const state = globalThis[Symbol.for('vowen.test-runner.bun-tests.test.mocks')]
export async function ensureTool(name, options = {}) {
  state.ensureToolCalls.push({ name, options })
  if (state.ensureToolImpl) {
    return state.ensureToolImpl(name, options)
  }
  return { available: false, binPath: undefined, error: 'not mocked' }
}
`,
      }
    }
    if (url === MOCK_CHILD_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
import * as real from '${CHILD_URL}'
const state = globalThis[Symbol.for('vowen.test-runner.bun-tests.test.mocks')]
export function spawnSync(cmd, args = [], options = {}) {
  state.spawnSyncCalls.push({ cmd, args: [...args], options })
  if (state.spawnSyncImpl) {
    return state.spawnSyncImpl(cmd, args, options)
  }
  return { status: 0, stdout: '', stderr: '' }
}
`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === BUN_TESTS_URL) {
      if (specifier === '../external-tools/manager.mts') {
        return { shortCircuit: true, url: MOCK_MANAGER_URL }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: MOCK_CHILD_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const bunTests = (await import(BUN_TESTS_URL)) as typeof BunTestsModule

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-bun-tests-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function resetMocks(t: test.TestContext): void {
  mockState.ensureToolCalls = []
  mockState.ensureToolImpl = undefined
  mockState.spawnSyncCalls = []
  mockState.spawnSyncImpl = undefined
  t.after(() => {
    mockState.ensureToolCalls = []
    mockState.ensureToolImpl = undefined
    mockState.spawnSyncCalls = []
    mockState.spawnSyncImpl = undefined
  })
}

test('readBunTestFiles handles missing, invalid, non-object, and valid settings files', t => {
  const emptyRepo = makeTempDir(t)
  assert.deepEqual(bunTests.readBunTestFiles(emptyRepo), [])

  const badJsonRepo = makeTempDir(t)
  writeFileSync(path.join(badJsonRepo, '.vowen.json'), '{bad')
  assert.deepEqual(bunTests.readBunTestFiles(badJsonRepo), [])

  const arrayRootRepo = makeTempDir(t)
  writeFileSync(path.join(arrayRootRepo, '.vowen.json'), '[]')
  assert.deepEqual(bunTests.readBunTestFiles(arrayRootRepo), [])

  const nullRootRepo = makeTempDir(t)
  writeFileSync(path.join(nullRootRepo, '.vowen.json'), 'null')
  assert.deepEqual(bunTests.readBunTestFiles(nullRootRepo), [])

  const badVitestRepo = makeTempDir(t)
  writeFileSync(
    path.join(badVitestRepo, '.vowen.json'),
    JSON.stringify({ vitest: [] }),
  )
  assert.deepEqual(bunTests.readBunTestFiles(badVitestRepo), [])

  const noVitestRepo = makeTempDir(t)
  writeFileSync(path.join(noVitestRepo, '.vowen.json'), JSON.stringify({}))
  assert.deepEqual(bunTests.readBunTestFiles(noVitestRepo), [])

  const noBunTestsRepo = makeTempDir(t)
  writeFileSync(
    path.join(noBunTestsRepo, '.vowen.json'),
    JSON.stringify({ vitest: {} }),
  )
  assert.deepEqual(bunTests.readBunTestFiles(noBunTestsRepo), [])

  const repoOverride = makeTempDir(t)
  mkdirSync(path.join(repoOverride, '.config/repo'), { recursive: true })
  writeFileSync(
    path.join(repoOverride, '.vowen.json'),
    JSON.stringify({ vitest: { bunTests: ['test/legacy.test.mts'] } }),
  )
  writeFileSync(
    path.join(repoOverride, '.config/repo/vowen.json'),
    JSON.stringify({
      vitest: { bunTests: ['test/b.test.mts', 'test/a.test.mts'] },
    }),
  )
  assert.deepEqual(bunTests.readBunTestFiles(repoOverride), [
    'test/a.test.mts',
    'test/b.test.mts',
  ])
})

test('parseBunTestFiles validates and sorts configured test paths', () => {
  assert.deepEqual(bunTests.parseBunTestFiles(undefined), [])
  assert.deepEqual(
    bunTests.parseBunTestFiles(['test/z.test.ts', 'test/a.test.mts']),
    ['test/a.test.mts', 'test/z.test.ts'],
  )

  assert.throws(
    () => bunTests.parseBunTestFiles('not-an-array'),
    /vitest\.bunTests must be an array/,
  )

  const invalidEntries: unknown[] = [
    [123],
    ['test/a.fuzz.test.mts'],
    ['../escape.test.mts'],
    ['test/*.test.mts'],
    ['test/a.test.mts', 'test/a.test.mts'],
  ]
  for (const entry of invalidEntries) {
    assert.throws(
      () => bunTests.parseBunTestFiles(entry),
      /Invalid vitest\.bunTests entry/,
    )
  }
})

test('resolveBunTestFiles verifies existence and reports missing paths', () => {
  const root = '/fake/repo'
  const existing = new Set([
    path.resolve(root, 'test/a.test.mts'),
    path.resolve(root, 'test/b.test.mts'),
  ])

  assert.deepEqual(
    bunTests.resolveBunTestFiles(
      ['test/b.test.mts', 'test/a.test.mts'],
      root,
      file => existing.has(file),
    ),
    ['test/a.test.mts', 'test/b.test.mts'],
  )

  assert.throws(
    () =>
      bunTests.resolveBunTestFiles(
        ['test/a.test.mts', 'test/missing.test.mts'],
        root,
        file => existing.has(file),
      ),
    /Configured vitest\.bunTests files are missing: test\/missing\.test\.mts/,
  )
})

test('selectBunTestFiles, selectBunTestsForFullSuite, and bunTestFilesForCi filter scope', () => {
  const configured = ['test/b.test.mts', 'test/a.test.mts']
  const root = '/fake/repo'

  assert.deepEqual(bunTests.selectBunTestFiles(configured, [], root), [])
  assert.deepEqual(
    bunTests.selectBunTestFiles(
      configured,
      [path.join(root, 'test/b.test.mts'), 'test/other.test.mts'],
      root,
    ),
    ['test/b.test.mts'],
  )
  assert.deepEqual(
    bunTests.selectBunTestFiles(configured, ['src/index.mts'], root),
    ['test/b.test.mts', 'test/a.test.mts'],
  )

  assert.deepEqual(bunTests.selectBunTestsForFullSuite(configured, [], root), [
    'test/a.test.mts',
    'test/b.test.mts',
  ])
  assert.deepEqual(
    bunTests.selectBunTestsForFullSuite(configured, ['test/a.test.mts'], root),
    ['test/a.test.mts'],
  )

  assert.deepEqual(bunTests.bunTestFilesForCi(configured, [], root), [])
  assert.deepEqual(
    bunTests.bunTestFilesForCi(configured, ['test/b.test.mts'], root),
    ['test/b.test.mts'],
  )
})

test('shardBunTestFiles partitions sorted files and rejects invalid shards', () => {
  const files = ['test/c.test.mts', 'test/a.test.mts', 'test/b.test.mts']
  assert.deepEqual(bunTests.shardBunTestFiles(files, undefined), [
    'test/a.test.mts',
    'test/b.test.mts',
    'test/c.test.mts',
  ])
  assert.deepEqual(bunTests.shardBunTestFiles(files, '1/2'), [
    'test/a.test.mts',
    'test/c.test.mts',
  ])
  assert.deepEqual(bunTests.shardBunTestFiles(files, '2/2'), [
    'test/b.test.mts',
  ])

  for (const badShard of ['0/2', '3/2', '1/0', 'abc', '1.5/2']) {
    assert.throws(
      () => bunTests.shardBunTestFiles(files, badShard),
      /Invalid Bun test shard/,
    )
  }
})

test('runConfiguredBunTests handles empty list, missing tool, success, and failure', async t => {
  resetMocks(t)

  assert.deepEqual(
    await bunTests.runConfiguredBunTests([], '/repo', 5000, 'pipe', 'direct'),
    { available: true, status: 0 },
  )
  assert.equal(mockState.ensureToolCalls.length, 0)

  mockState.ensureToolImpl = async () => ({
    available: false,
    binPath: undefined,
    error: 'bun missing',
  })
  assert.deepEqual(
    await bunTests.runConfiguredBunTests(
      ['test/a.test.mts'],
      '/repo',
      5000,
      'pipe',
      'direct',
    ),
    { available: false, status: 1, error: 'bun missing' },
  )

  mockState.ensureToolImpl = async () => ({
    available: false,
    binPath: undefined,
  })
  assert.deepEqual(
    await bunTests.runConfiguredBunTests(
      ['test/a.test.mts'],
      '/repo',
      5000,
      'pipe',
      'direct',
    ),
    { available: false, status: 1, error: 'Bun is not configured.' },
  )

  mockState.ensureToolImpl = async () => ({
    available: true,
    binPath: '/tools/bun',
  })
  mockState.spawnSyncImpl = () => ({ status: 0, stderr: '', stdout: 'ok' })
  assert.deepEqual(
    await bunTests.runConfiguredBunTests(
      ['test/a.test.mts'],
      '/repo',
      5000,
      'inherit',
      'direct',
    ),
    { available: true, status: 0 },
  )
  assert.deepEqual(mockState.spawnSyncCalls[0], {
    cmd: '/tools/bun',
    args: ['test', './test/a.test.mts'],
    options: {
      cwd: '/repo',
      shell: false,
      stdio: 'inherit',
      timeout: 5000,
      encoding: 'utf8',
    },
  })

  mockState.spawnSyncImpl = () => ({
    status: 1,
    error: new Error('timed out'),
    stderr: 'failed test',
  })
  assert.deepEqual(
    await bunTests.runConfiguredBunTests(
      ['test/a.test.mts'],
      '/repo',
      9000,
      'pipe',
      'shell',
    ),
    {
      available: true,
      status: 1,
      error: 'timed out',
      stderr: 'failed test',
    },
  )
  assert.equal(mockState.spawnSyncCalls[1]?.options['shell'], true)
})
