import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { vowenReposPath } from '../../../../../.vowen/scripts/check/member-ci-fires-on-push.mts'

interface RunCaptureCall {
  args: string[]
  cmd: string
  cwd: string
}

interface LogEntry {
  level: 'error' | 'fail' | 'log' | 'success' | 'warn'
  message: string
}

interface PruneCachesMockState {
  logs: LogEntry[]
  resolveRepoSlugHandler: () => Promise<string | undefined>
  runCaptureCalls: RunCaptureCall[]
  runCaptureHandler: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stderr: string; stdout: string }>
  scriptArgs: string[]
}

const tempRepoRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-prune-'))

const MOCK_KEY = Symbol.for('vowen.test.cachePruneMocks')
const mockState: PruneCachesMockState = {
  logs: [],
  resolveRepoSlugHandler: async () => undefined,
  runCaptureCalls: [],
  runCaptureHandler: async () => ({ code: 0, stderr: '', stdout: '' }),
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cp-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = ${JSON.stringify(tempRepoRoot)}\n`,
      }
    }
    if (url === 'mock:cp-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cachePruneMocks')]
          export function getScriptArgs() {
            return [...state.scriptArgs]
          }
          export function getScriptLogger() {
            return {
              error(message) {
                state.logs.push({ level: 'error', message })
              },
              fail(message) {
                state.logs.push({ level: 'fail', message })
              },
              log(message) {
                state.logs.push({ level: 'log', message })
              },
              success(message) {
                state.logs.push({ level: 'success', message })
              },
              warn(message) {
                state.logs.push({ level: 'warn', message })
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:cp-registry-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cachePruneMocks')]
          export async function runCapture(cmd, args, cwd) {
            state.runCaptureCalls.push({ cmd, args, cwd })
            return state.runCaptureHandler(cmd, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:cp-runs-prune') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cachePruneMocks')]
          export async function resolveRepoSlug() {
            return state.resolveRepoSlugHandler()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/workflow/caches/prune.mts')
    ) {
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:cp-paths' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cp-script-output' }
      }
      if (specifier === '../../registry/shared.mts') {
        return { shortCircuit: true, url: 'mock:cp-registry-shared' }
      }
      if (specifier === '../runs/prune.mts') {
        return { shortCircuit: true, url: 'mock:cp-runs-prune' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  SCRIPT_META,
  cacheKeyPrefix,
  deleteCache,
  formatGb,
  freshnessCutoff,
  groupCachesByPrefix,
  listCaches,
  main,
  pruneRepoCaches,
  resolveCachePolicy,
  resolveKeepCount,
  resolveMaxBytes,
  selectCachesToDelete,
} = await import('../../../../../.vowen/scripts/workflow/caches/prune.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRepoRoot, { force: true, recursive: true })
})

const MS_PER_DAY = 86_400_000
const GB = 1024 ** 3
const MB = 1024 ** 2

function resetMockState(): void {
  mockState.logs.length = 0
  mockState.runCaptureCalls.length = 0
  mockState.scriptArgs = []
  mockState.resolveRepoSlugHandler = async () => undefined
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stderr: '',
    stdout: '',
  })
}

function makeCache(
  id: number,
  key: string,
  lastAccessedAt: number,
  sizeInBytes: number,
  ref = 'refs/heads/main',
) {
  return { id, key, lastAccessedAt, ref, sizeInBytes }
}

test('cacheKeyPrefix strips codeql generation, trailing hashes, and preserves non-hash keys', () => {
  const sha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
  assert.equal(
    cacheKeyPrefix(`codeql-overlay-base-database-js-${sha}-12-34`),
    'codeql-overlay-base-database-js',
  )
  // Starts with codeql prefix but lacks generation suffix -> falls through to trailing hash check
  assert.equal(
    cacheKeyPrefix('codeql-overlay-base-database-js-deadbeef'),
    'codeql-overlay-base-database-js',
  )
  assert.equal(
    cacheKeyPrefix('codeql-overlay-base-database-js-custom'),
    'codeql-overlay-base-database-js-custom',
  )
  // Normal trailing hash (8+ hex chars)
  assert.equal(cacheKeyPrefix('Linux-cargo-0123456789abcdef'), 'Linux-cargo')
  // Short hex (< 8 chars) or version suffix is kept
  assert.equal(cacheKeyPrefix('Linux-cargo-0123456'), 'Linux-cargo-0123456')
  assert.equal(cacheKeyPrefix('Linux-node-v22'), 'Linux-node-v22')
  // No dash or leading dash (cut <= 0)
  assert.equal(cacheKeyPrefix('singlekey'), 'singlekey')
  assert.equal(cacheKeyPrefix('-abcdef12'), '-abcdef12')
})

test('groupCachesByPrefix groups by prefix and sorts newest-first with id tie-breaker', () => {
  assert.equal(groupCachesByPrefix([]).size, 0)

  const a1 = makeCache(10, 'Linux-pnpm-aaaaaaaa', 1000, 100)
  const a2 = makeCache(20, 'Linux-pnpm-bbbbbbbb', 1000, 200)
  const a3 = makeCache(5, 'Linux-pnpm-cccccccc', 2000, 300)
  const b1 = makeCache(1, 'macOS-brew-11111111', 500, 50)

  const groups = groupCachesByPrefix([a1, a2, a3, b1])
  assert.equal(groups.size, 2)
  assert.deepEqual(
    groups.get('Linux-pnpm')?.map(entry => entry.id),
    [5, 20, 10],
  )
  assert.deepEqual(
    groups.get('macOS-brew')?.map(entry => entry.id),
    [1],
  )
})

test('freshnessCutoff measures back from newest entry access time', () => {
  assert.equal(freshnessCutoff([], 7), -7 * MS_PER_DAY)

  const t0 = 1_700_000_000_000
  const entries = [
    makeCache(1, 'a', t0 - 10 * MS_PER_DAY, 10),
    makeCache(2, 'b', t0, 10),
    makeCache(3, 'c', t0 - 2 * MS_PER_DAY, 10),
  ]
  assert.equal(freshnessCutoff(entries, 7), t0 - 7 * MS_PER_DAY)
})

test('selectCachesToDelete applies per-group keep and fits under budget', () => {
  const now = 1_700_000_000_000
  const entries = [
    makeCache(1, 'g1-11111111', now - 1 * MS_PER_DAY, 100),
    makeCache(2, 'g1-22222222', now - 2 * MS_PER_DAY, 100),
    makeCache(3, 'g1-33333333', now - 3 * MS_PER_DAY, 100),
    makeCache(4, 'g2-11111111', now - 1 * MS_PER_DAY, 150),
  ]
  const sel = selectCachesToDelete(entries, {
    freshDays: 7,
    keep: 2,
    maxBytes: 400,
  })
  assert.equal(sel.budgetUnreachable, false)
  assert.equal(sel.totalBytes, 450)
  assert.equal(sel.projectedBytes, 350)
  assert.deepEqual(
    sel.doomed.map(entry => entry.id),
    [3],
  )
})

test('selectCachesToDelete evicts coldest stale survivors in ascending access/id order until under budget', () => {
  const now = 1_700_000_000_000
  const staleTime = now - 10 * MS_PER_DAY
  const boundaryFreshTime = now - 7 * MS_PER_DAY
  const entries = [
    // Newest entry sets cutoff = now - 7 days
    makeCache(10, 'fresh-a', now, 200),
    // At exact cutoff -> treated as fresh (not < cutoff)
    makeCache(11, 'fresh-b', boundaryFreshTime, 200),
    // Stale tie at staleTime -> id 2 evicted before id 5
    makeCache(5, 'stale-b', staleTime, 200),
    makeCache(2, 'stale-a', staleTime, 200),
    // Older stale entry -> evicted first
    makeCache(1, 'stale-oldest', now - 20 * MS_PER_DAY, 200),
  ]

  // Projected after keep=2: all 5 survive (1000 bytes). Budget=600 -> need to evict 2 stale entries (400 bytes).
  const sel = selectCachesToDelete(entries, {
    freshDays: 7,
    keep: 2,
    maxBytes: 600,
  })
  assert.equal(sel.budgetUnreachable, false)
  assert.equal(sel.projectedBytes, 600)
  assert.deepEqual(
    sel.doomed.map(entry => entry.id),
    [1, 2],
  )

  // Budget=300 cannot be reached because fresh entries alone total 400 bytes
  const unreachable = selectCachesToDelete(entries, {
    freshDays: 7,
    keep: 2,
    maxBytes: 300,
  })
  assert.equal(unreachable.budgetUnreachable, true)
  assert.equal(unreachable.projectedBytes, 400)
  assert.deepEqual(
    unreachable.doomed.map(entry => entry.id),
    [1, 2, 5],
  )
})

test('formatGb, resolveKeepCount, and resolveMaxBytes parse and format values', () => {
  assert.equal(formatGb(0), '0.00 GB')
  assert.equal(formatGb(GB), '1.00 GB')
  assert.equal(formatGb(2.5 * GB), '2.50 GB')

  assert.equal(resolveKeepCount('0'), 0)
  assert.equal(resolveKeepCount('5'), 5)
  assert.equal(resolveKeepCount('-1'), undefined)
  assert.equal(resolveKeepCount('1.5'), undefined)
  assert.equal(resolveKeepCount('nope'), undefined)

  assert.equal(resolveMaxBytes('1024'), 1024)
  assert.equal(resolveMaxBytes(' 512b '), 512)
  assert.equal(resolveMaxBytes('2mb'), 2 * MB)
  assert.equal(resolveMaxBytes('1.5 GB'), 1.5 * GB)
  assert.equal(resolveMaxBytes('0'), undefined)
  assert.equal(resolveMaxBytes('0gb'), undefined)
  assert.equal(resolveMaxBytes('-1gb'), undefined)
  assert.equal(resolveMaxBytes('10kb'), undefined)
  assert.equal(resolveMaxBytes('abc'), undefined)
})

test('listCaches handles gh failure and parses valid/malformed TSV lines', async () => {
  resetMockState()
  mockState.runCaptureHandler = async () => ({
    code: 1,
    stderr: 'auth failed',
    stdout: '',
  })
  assert.equal(await listCaches('o/r'), undefined)

  resetMockState()
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stderr: '',
    stdout: [
      '',
      '  ',
      '101\tkey-one\trefs/heads/main\t4096\t2026-11-01T00:00:00Z',
      '102\tkey-two\t\tbadsize\tnot-a-date\r',
      '103\tkey-three',
      'notanid\tkey-four\trefs/heads/main\t10\t2026-11-01T00:00:00Z',
      '104\t\trefs/heads/main\t10\t2026-11-01T00:00:00Z',
    ].join('\n'),
  })

  const entries = await listCaches('owner/repo')
  assert.deepEqual(entries, [
    {
      id: 101,
      key: 'key-one',
      lastAccessedAt: Date.parse('2026-11-01T00:00:00Z'),
      ref: 'refs/heads/main',
      sizeInBytes: 4096,
    },
    {
      id: 102,
      key: 'key-two',
      lastAccessedAt: 0,
      ref: '',
      sizeInBytes: 0,
    },
    {
      id: 103,
      key: 'key-three',
      lastAccessedAt: 0,
      ref: '',
      sizeInBytes: 0,
    },
  ])
  assert.equal(mockState.runCaptureCalls[0]?.cmd, 'gh')
  assert.equal(mockState.runCaptureCalls[0]?.cwd, tempRepoRoot)
})

test('deleteCache returns true on zero exit and false on non-zero exit', async () => {
  resetMockState()
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stderr: '',
    stdout: '',
  })
  assert.equal(await deleteCache('o/r', 42), true)
  assert.deepEqual(mockState.runCaptureCalls[0]?.args, [
    'api',
    '-X',
    'DELETE',
    '/repos/o/r/actions/caches/42',
  ])

  mockState.runCaptureHandler = async () => ({
    code: 1,
    stderr: 'not found',
    stdout: '',
  })
  assert.equal(await deleteCache('o/r', 43), false)
})

test('pruneRepoCaches handles list failure, dry-run, deletions, failed deletes, and unreachable budget', async () => {
  // 1. Listing fails
  resetMockState()
  mockState.runCaptureHandler = async () => ({
    code: 1,
    stderr: 'err',
    stdout: '',
  })
  const failedList = await pruneRepoCaches('o/r', {
    dryRun: false,
    policy: { freshDays: 7, keep: 2, maxBytes: GB },
  })
  assert.deepEqual(failedList, {
    deleted: 0,
    failed: 0,
    ok: false,
    reclaimedBytes: 0,
  })
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('Listing caches failed'),
    ),
  )

  // 2. Dry-run with doomed entries + unreachable budget
  resetMockState()
  const nowIso = '2026-11-28T00:00:00Z'
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args.includes('--paginate')) {
      return {
        code: 0,
        stderr: '',
        stdout: [
          `1\tapp-11111111\trefs/heads/main\t${GB}\t${nowIso}`,
          `2\tapp-22222222\trefs/heads/main\t${GB}\t2026-11-27T00:00:00Z`,
        ].join('\n'),
      }
    }
    throw new Error('delete should not be called in dry-run')
  }
  const dryRes = await pruneRepoCaches('o/r', {
    dryRun: true,
    policy: { freshDays: 7, keep: 1, maxBytes: Math.floor(0.5 * GB) },
  })
  assert.deepEqual(dryRes, {
    deleted: 0,
    failed: 0,
    ok: false,
    reclaimedBytes: 0,
  })
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes('would delete app-22222222'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes('would leave'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('Still over budget after pruning'),
    ),
  )

  // 3. Real delete with partial delete failures and reachable budget
  resetMockState()
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args.includes('--paginate')) {
      return {
        code: 0,
        stderr: '',
        stdout: [
          `10\tapp-aaaaaaaa\trefs/heads/main\t${MB}\t${nowIso}`,
          `11\tapp-bbbbbbbb\trefs/heads/main\t${2 * MB}\t2026-11-27T00:00:00Z`,
          `12\tapp-cccccccc\trefs/heads/main\t${3 * MB}\t2026-11-26T00:00:00Z`,
        ].join('\n'),
      }
    }
    // Delete 11 succeeds, delete 12 fails
    return args[3]?.endsWith('/11')
      ? { code: 0, stderr: '', stdout: '' }
      : { code: 1, stderr: 'forbidden', stdout: '' }
  }
  const realRes = await pruneRepoCaches('o/r', {
    dryRun: false,
    policy: { freshDays: 7, keep: 1, maxBytes: 10 * MB },
  })
  assert.deepEqual(realRes, {
    deleted: 1,
    failed: 1,
    ok: true,
    reclaimedBytes: 2 * MB,
  })
  assert.ok(
    mockState.logs.some(l => l.level === 'log' && l.message.includes('leaves')),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'warn' && l.message.includes('1 delete(s) failed'),
    ),
  )
})

test('resolveCachePolicy validates flags and falls back to defaults', () => {
  resetMockState()
  assert.deepEqual(resolveCachePolicy({}), {
    freshDays: 7,
    keep: 2,
    maxBytes: 8 * GB,
  })
  assert.deepEqual(
    resolveCachePolicy({
      'fresh-days': '3',
      keep: '1',
      'max-bytes': '500mb',
    }),
    {
      freshDays: 3,
      keep: 1,
      maxBytes: 500 * MB,
    },
  )

  for (const [flag, bad] of [
    ['fresh-days', '-1'],
    ['keep', 'abc'],
    ['max-bytes', '0'],
  ] as const) {
    resetMockState()
    assert.equal(resolveCachePolicy({ [flag]: bad }), undefined)
    assert.ok(
      mockState.logs.some(
        l => l.level === 'fail' && l.message.includes(`Invalid --${flag}`),
      ),
    )
  }
})

test('main handles invalid policy, invalid/missing targets, detected repo, and dry-run', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  // 1. Invalid policy sets exitCode = 1
  resetMockState()
  process.exitCode = undefined
  mockState.scriptArgs = ['--keep', 'bad']
  await main()
  assert.equal(process.exitCode, 1)

  // 2. Invalid --repo sets exitCode = 1
  resetMockState()
  process.exitCode = undefined
  mockState.scriptArgs = ['--repo', 'not-a-slug']
  await main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('Invalid --repo value'),
    ),
  )

  // 3. --all without vowen-repos.json sets exitCode = 1
  resetMockState()
  process.exitCode = undefined
  mockState.scriptArgs = ['--all']
  await main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('No vowen roster at'),
    ),
  )

  // 4. Auto-detect fails when resolveRepoSlug returns undefined
  resetMockState()
  process.exitCode = undefined
  mockState.scriptArgs = []
  mockState.resolveRepoSlugHandler = async () => undefined
  await main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('Could not resolve owner/repo'),
    ),
  )

  // 5. Auto-detect succeeds + --dry-run
  resetMockState()
  process.exitCode = undefined
  mockState.scriptArgs = ['--dry-run']
  mockState.resolveRepoSlugHandler = async () => 'detected/repo'
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stderr: '',
    stdout: '',
  })
  await main()
  assert.equal(process.exitCode, undefined)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message.includes('[dry-run]'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' && l.message.includes('Dry-run across 1 repo(s)'),
    ),
  )

  // 6. Explicit valid --repo succeeds without --dry-run
  resetMockState()
  process.exitCode = undefined
  mockState.scriptArgs = ['--repo', 'my-org/my-repo', '--keep', '1']
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args.includes('--paginate')) {
      return {
        code: 0,
        stderr: '',
        stdout: [
          `1\tbuild-11111111\trefs/heads/main\t${MB}\t2026-11-28T00:00:00Z`,
          `2\tbuild-22222222\trefs/heads/main\t${2 * MB}\t2026-11-27T00:00:00Z`,
        ].join('\n'),
      }
    }
    return { code: 0, stderr: '', stdout: '' }
  }
  await main()
  assert.equal(process.exitCode, undefined)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message.includes('Pruned 1 cache(s), reclaiming'),
    ),
  )
})

test('main --all prunes across concurrent workers and reports partial/thrown repo failures', async t => {
  const prevExitCode = process.exitCode
  const rosterPath = vowenReposPath(tempRepoRoot)
  t.after(() => {
    process.exitCode = prevExitCode
    rmSync(path.dirname(rosterPath), { force: true, recursive: true })
  })

  mkdirSync(path.dirname(rosterPath), { recursive: true })
  writeFileSync(
    rosterPath,
    JSON.stringify({
      repos: [
        { name: 'repo-ok', owner: 'org' },
        { name: 'repo-fail-list', owner: 'org' },
        { name: 'repo-throw', owner: 'org' },
        { name: 'repo-ok-2', owner: 'org' },
      ],
    }),
    'utf8',
  )

  resetMockState()
  process.exitCode = undefined
  mockState.scriptArgs = ['--all']
  mockState.runCaptureHandler = async (_cmd, args) => {
    const endpoint = args[2] ?? ''
    if (endpoint.includes('repo-throw')) {
      throw new Error('boom')
    }
    if (endpoint.includes('repo-fail-list')) {
      return { code: 1, stderr: 'denied', stdout: '' }
    }
    return { code: 0, stderr: '', stdout: '' }
  }

  await main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'error' && l.message.includes('[org/repo-throw] boom'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes(
          'Cache pruning incomplete for org/repo-fail-list and org/repo-throw',
        ),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'success' && l.message.includes('across 4 repo(s)'),
    ),
  )
})

test('SCRIPT_META describes the cache prune command', () => {
  assert.equal(SCRIPT_META.json, 'result')
  assert.match(SCRIPT_META.describe, /cache/i)
  assert.match(SCRIPT_META.help, /--max-bytes/)
})
