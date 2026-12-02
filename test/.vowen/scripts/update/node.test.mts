import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { NodeRelease } from '../../../../.vowen/scripts/update/node.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface NodeMockState {
  fetchGitHubCalls: string[]
  fetchGitHubHandler: (url: string) => Promise<unknown>
  logs: LogEntry[]
  setRepoRoot: (root: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.updateNodeMocks')
const DAY_MS = 86_400_000

const mockState: NodeMockState = {
  fetchGitHubCalls: [],
  fetchGitHubHandler: async () => [],
  logs: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:update-node-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateNodeMocks')]
          export function getScriptArgs() { return [] }
          export function getScriptLogger() {
            return {
              info: message => state.logs.push({ level: 'info', message }),
              log: message => state.logs.push({ level: 'log', message }),
              warn: message => state.logs.push({ level: 'warn', message }),
              error: message => state.logs.push({ level: 'error', message }),
              fail: message => state.logs.push({ level: 'fail', message }),
              success: message => state.logs.push({ level: 'success', message }),
            }
          }
        `,
      }
    }
    if (url === 'mock:update-node-github-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateNodeMocks')]
          export function fetchGitHub(url) {
            state.fetchGitHubCalls.push(url)
            return state.fetchGitHubHandler(url)
          }
        `,
      }
    }
    if (url === 'mock:update-node-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.updateNodeMocks')]
          export let REPO_ROOT = ''
          state.setRepoRoot = next => {
            REPO_ROOT = next
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/update/node.mts')) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:update-node-script-output' }
      }
      if (specifier === '../github/request.mts') {
        return { shortCircuit: true, url: 'mock:update-node-github-request' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:update-node-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  NODE_WAIVER_DAYS,
  fetchNodeReleasesViaGithubApi,
  main,
  parseNodeReleases,
  planNodeBump,
  readNodeVersion,
  recordNodeSoakWaiver,
  soakBypassVersion,
  writeNodeVersion,
} = await import('../../../../.vowen/scripts/update/node.mts')

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-update-node-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function resetMocks(repoRoot = ''): void {
  mockState.fetchGitHubCalls = []
  mockState.fetchGitHubHandler = async () => []
  mockState.logs = []
  mockState.setRepoRoot(repoRoot)
}

test.after(() => {
  hooks.deregister()
})

test('parseNodeReleases filters prereleases, bad tags, and bad dates', () => {
  const parsed = parseNodeReleases([
    {
      prerelease: true,
      published_at: '2026-01-10T00:00:00Z',
      tag_name: 'v22.15.0',
    },
    {
      prerelease: false,
      published_at: '2026-01-10T00:00:00Z',
      tag_name: '',
    },
    {
      prerelease: false,
      published_at: '2026-01-10T00:00:00Z',
      tag_name: undefined,
    },
    {
      prerelease: false,
      published_at: '2026-01-10T00:00:00Z',
      tag_name: 'vnot-a-semver',
    },
    {
      prerelease: false,
      published_at: '',
      tag_name: 'v22.14.0',
    },
    {
      prerelease: false,
      published_at: undefined,
      tag_name: 'v22.14.0',
    },
    {
      prerelease: false,
      published_at: 'not-a-date',
      tag_name: 'v22.14.0',
    },
    {
      prerelease: false,
      published_at: '2026-01-05T12:00:00Z',
      tag_name: 'v22.13.0',
    },
    {
      published_at: '2026-01-06T12:00:00Z',
      tag_name: '22.14.0',
    },
  ])

  assert.equal(parsed.length, 2)
  assert.equal(parsed[0]?.version, '22.13.0')
  assert.equal(parsed[0]?.publishedAt.toISOString(), '2026-01-05T12:00:00.000Z')
  assert.equal(parsed[1]?.version, '22.14.0')
  assert.equal(parsed[1]?.publishedAt.toISOString(), '2026-01-06T12:00:00.000Z')
})

test('planNodeBump throws on invalid current pin', () => {
  assert.throws(
    () =>
      planNodeBump({
        current: 'not-semver',
        now: new Date('2026-02-01T00:00:00Z'),
        releases: [],
        soakDays: 7,
      }),
    { message: /Invalid current Node pin/ },
  )
})

test('planNodeBump filters by same major, partitions cleared vs held, and sorts held descending', () => {
  const now = new Date('2026-02-10T00:00:00Z')
  const releases: NodeRelease[] = [
    // Different major -> ignored
    { publishedAt: new Date('2026-01-01T00:00:00Z'), version: '24.0.0' },
    // Same or older -> ignored
    { publishedAt: new Date('2026-01-01T00:00:00Z'), version: '22.10.0' },
    { publishedAt: new Date('2026-01-01T00:00:00Z'), version: '22.9.0' },
    // Cleared (age >= 7d)
    { publishedAt: new Date('2026-02-01T00:00:00Z'), version: '22.11.0' },
    { publishedAt: new Date('2026-02-03T00:00:00Z'), version: '22.12.0' },
    // Held (age < 7d), out of order
    { publishedAt: new Date('2026-02-05T00:00:00Z'), version: '22.13.0' },
    { publishedAt: new Date('2026-02-09T00:00:00Z'), version: '22.15.0' },
    { publishedAt: new Date('2026-02-07T00:00:00Z'), version: '22.14.0' },
  ]

  const plan = planNodeBump({
    current: '22.10.0',
    now,
    releases,
    soakDays: 7,
  })

  assert.equal(plan.current, '22.10.0')
  assert.equal(plan.proposed, '22.12.0')
  assert.deepEqual(
    plan.held.map(h => h.version),
    ['22.15.0', '22.14.0', '22.13.0'],
  )
  assert.equal(plan.held[0]?.ageMs, 1 * DAY_MS)
  assert.equal(plan.held[0]?.remainingMs, 6 * DAY_MS)

  const noClearedPlan = planNodeBump({
    current: '22.12.0',
    now,
    releases,
    soakDays: 7,
  })
  assert.equal(noClearedPlan.proposed, undefined)
  assert.equal(noClearedPlan.held.length, 3)
})

test('readNodeVersion and writeNodeVersion read, validate, and lift mirror lock', t => {
  const dir = makeTempDir(t)

  assert.throws(() => readNodeVersion(dir), {
    message: /Missing Node pin file/,
  })

  const pinFile = path.join(dir, '.node-version')
  writeFileSync(pinFile, '   \n', 'utf8')
  assert.throws(() => readNodeVersion(dir), {
    message: /Empty Node pin file/,
  })

  writeFileSync(pinFile, '  22.10.0 \n', 'utf8')
  assert.equal(readNodeVersion(dir), '22.10.0')

  chmodSync(pinFile, 0o444)
  writeNodeVersion(dir, '22.12.0')
  assert.equal(readFileSync(pinFile, 'utf8'), '22.12.0\n')
})

test('recordNodeSoakWaiver handles missing workspace, missing anchor, duplicate, and splice', t => {
  const dir = makeTempDir(t)
  const release: NodeRelease = {
    publishedAt: new Date('2026-02-09T12:34:56Z'),
    version: '22.15.0',
  }

  assert.equal(NODE_WAIVER_DAYS, 7)
  assert.equal(recordNodeSoakWaiver(dir, '22.15.0', release), undefined)

  const workspacePath = path.join(dir, 'pnpm-workspace.yaml')
  writeFileSync(workspacePath, 'packages:\n  - packages/*\n', 'utf8')
  assert.equal(recordNodeSoakWaiver(dir, '22.15.0', release), undefined)

  writeFileSync(
    workspacePath,
    'minimumReleaseAge: 10080\npackages:\n  - packages/*\n',
    'utf8',
  )
  const removable = recordNodeSoakWaiver(dir, '22.15.0', release)
  assert.equal(removable, '2026-02-16')
  const updated = readFileSync(workspacePath, 'utf8')
  assert.match(
    updated,
    /# published: 2026-02-09 \| removable: 2026-02-16\n  - 'node@22\.15\.0'/,
  )

  // Calling again is idempotent (next === content branch).
  const second = recordNodeSoakWaiver(dir, '22.15.0', release)
  assert.equal(second, '2026-02-16')
  assert.equal(readFileSync(workspacePath, 'utf8'), updated)
})

test('fetchNodeReleasesViaGithubApi parses array payloads and rejects non-arrays', async () => {
  resetMocks()
  mockState.fetchGitHubHandler = async () => ({ message: 'unexpected object' })
  await assert.rejects(() => fetchNodeReleasesViaGithubApi(), {
    message: /Unexpected nodejs\/node release payload/,
  })
  assert.deepEqual(mockState.fetchGitHubCalls, [
    'https://api.github.com/repos/nodejs/node/releases?per_page=100',
  ])

  resetMocks()
  mockState.fetchGitHubHandler = async () => [
    {
      prerelease: false,
      published_at: '2026-02-01T00:00:00Z',
      tag_name: 'v22.12.0',
    },
  ]
  const releases = await fetchNodeReleasesViaGithubApi()
  assert.equal(releases.length, 1)
  assert.equal(releases[0]?.version, '22.12.0')
})

test('soakBypassVersion extracts version value when present', () => {
  assert.equal(soakBypassVersion(['--soak-days', '7']), undefined)
  assert.equal(soakBypassVersion(['--soak-bypass']), undefined)
  assert.equal(
    soakBypassVersion(['--soak-days', '7', '--soak-bypass', '22.15.0']),
    '22.15.0',
  )
})

test('main rejects unknown flags and returns exit code 2 for missing --soak-days', async t => {
  const dir = makeTempDir(t)
  resetMocks(dir)

  await assert.rejects(
    () => main(['--unknown', '--soak-days', '7'], async () => []),
    {
      message: /unrecognized flag --unknown/,
    },
  )

  const code = await main([], async () => [])
  assert.equal(code, 2)
  assert.equal(mockState.logs[0]?.level, 'error')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /Missing or invalid --soak-days/,
  )
})

test('main returns exit code 1 when .node-version is missing', async t => {
  const dir = makeTempDir(t)
  resetMocks(dir)

  const code = await main(['--soak-days', '7'], async () => [])
  assert.equal(code, 1)
  assert.equal(mockState.logs[0]?.level, 'error')
  assert.match(mockState.logs[0]?.message ?? '', /Missing Node pin file/)
})

test('main handles --soak-bypass errors, dry-run, and apply with and without waiver anchor', async t => {
  const dir = makeTempDir(t)
  const pinFile = path.join(dir, '.node-version')
  writeFileSync(pinFile, '22.10.0\n', 'utf8')

  const releases: NodeRelease[] = [
    { publishedAt: new Date(), version: '22.15.0' },
    { publishedAt: new Date(), version: '24.1.0' },
  ]

  // Unpublished version
  resetMocks(dir)
  assert.equal(
    await main(
      ['--soak-days', '7', '--soak-bypass', '22.99.0'],
      async () => releases,
    ),
    1,
  )
  assert.match(
    mockState.logs[0]?.message ?? '',
    /--soak-bypass names an unpublished version/,
  )

  // Major mismatch
  resetMocks(dir)
  assert.equal(
    await main(
      ['--soak-days', '7', '--soak-bypass', '24.1.0'],
      async () => releases,
    ),
    1,
  )
  assert.match(
    mockState.logs[0]?.message ?? '',
    /--soak-bypass crosses the major line/,
  )

  // Dry-run
  resetMocks(dir)
  assert.equal(
    await main(
      ['--dry-run', '--soak-days', '7', '--soak-bypass', '22.15.0'],
      async () => releases,
    ),
    0,
  )
  assert.equal(readFileSync(pinFile, 'utf8'), '22.10.0\n')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /would bump 22\.10\.0 -> 22\.15\.0/,
  )

  // Apply without pnpm-workspace.yaml (waiver NOT recorded warning)
  resetMocks(dir)
  assert.equal(
    await main(
      ['--soak-days', '7', '--soak-bypass', '22.15.0'],
      async () => releases,
    ),
    0,
  )
  assert.equal(readFileSync(pinFile, 'utf8'), '22.15.0\n')
  assert.ok(mockState.logs.some(entry => entry.level === 'success'))
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'warn' && entry.message.includes('waiver NOT recorded'),
    ),
  )

  // Apply with pnpm-workspace.yaml anchor (waiver recorded)
  writeFileSync(pinFile, '22.10.0\n', 'utf8')
  const workspaceFile = path.join(dir, 'pnpm-workspace.yaml')
  writeFileSync(workspaceFile, 'minimumReleaseAge: 10080\n', 'utf8')
  resetMocks(dir)
  assert.equal(
    await main(
      ['--soak-days', '7', '--soak-bypass', '22.15.0'],
      async () => releases,
    ),
    0,
  )
  assert.equal(readFileSync(pinFile, 'utf8'), '22.15.0\n')
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'info' && entry.message.includes('waiver recorded'),
    ),
  )
})

test('main plans held-only, dry-run proposed, apply proposed, and default fetchReleases', async t => {
  const dir = makeTempDir(t)
  const pinFile = path.join(dir, '.node-version')
  writeFileSync(pinFile, '22.10.0\n', 'utf8')

  const nowMs = Date.now()
  const heldOnly: NodeRelease[] = [
    { publishedAt: new Date(nowMs - 2 * DAY_MS), version: '22.15.0' },
  ]

  // Held-only, no proposed bump
  resetMocks(dir)
  assert.equal(await main(['--soak-days', '7'], async () => heldOnly), 0)
  assert.ok(
    mockState.logs.some(entry => entry.message.includes('held: 22.15.0')),
  )
  assert.ok(
    mockState.logs.some(entry =>
      entry.message.includes('no soak-cleared release newer'),
    ),
  )

  // Default fetchReleases via GitHub mock in dry-run with cleared release
  resetMocks(dir)
  const oldIso = new Date(nowMs - 14 * DAY_MS).toISOString()
  mockState.fetchGitHubHandler = async () => [
    { prerelease: false, published_at: oldIso, tag_name: 'v22.12.0' },
  ]
  assert.equal(await main(['--dry-run', '--soak-days', '7']), 0)
  assert.equal(readFileSync(pinFile, 'utf8'), '22.10.0\n')
  assert.ok(
    mockState.logs.some(entry =>
      entry.message.includes('would bump 22.10.0 -> 22.12.0'),
    ),
  )

  // Apply cleared release
  resetMocks(dir)
  assert.equal(
    await main(['--soak-days', '7'], async () => [
      { publishedAt: new Date(nowMs - 14 * DAY_MS), version: '22.12.0' },
    ]),
    0,
  )
  assert.equal(readFileSync(pinFile, 'utf8'), '22.12.0\n')
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'success' &&
        entry.message.includes('wrote 22.12.0 to .node-version (was 22.10.0)'),
    ),
  )
})
