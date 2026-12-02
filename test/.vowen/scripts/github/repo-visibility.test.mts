import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  clearPath,
  setPath,
} from '../../../../.vowen/scripts/paths/runtime.mts'
import {
  closeVowenState,
  openVowenState,
} from '../../../../.vowen/scripts/state/db.mts'

interface SpawnSyncResult {
  status: number | null
  stdout: string
}

interface RepoVisibilityMockState {
  spawnSync?: (command: string, args: readonly string[]) => SpawnSyncResult
}

const MOCK_KEY = Symbol.for('vowen.test.repoVisibilityMocks')
const mockState: RepoVisibilityMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:repo-visibility-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.repoVisibilityMocks')]
          export function spawnSync(command, args) {
            if (state.spawnSync) {
              return state.spawnSync(command, args)
            }
            return { status: 1, stdout: '' }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/github/repo-visibility.mts',
      ) &&
      specifier === '../process/child-process.mts'
    ) {
      return {
        shortCircuit: true,
        url: 'mock:repo-visibility-child-process',
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  forceRefreshOwnerRoster,
  getRosterStats,
  isRepoPrivateOrUnknown,
  isRepoPublic,
  refreshOwnerRoster,
  rosterIsFresh,
  setupRosterDb,
} = await import('../../../../.vowen/scripts/github/repo-visibility.mts')

function useTempStateDb(t: test.TestContext): void {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-repo-visibility-'))
  closeVowenState()
  setPath('socket-state-dir', dir)
  t.after(() => {
    closeVowenState()
    clearPath('socket-state-dir')
    mockState.spawnSync = undefined
    rmSync(dir, { recursive: true, force: true })
  })
}

test('rosterIsFresh, isRepoPublic, and isRepoPrivateOrUnknown handle missing, stale, private, and public repos', t => {
  useTempStateDb(t)
  const now = 1_700_000_000_000
  t.mock.method(Date, 'now', () => now)

  assert.equal(rosterIsFresh('Example-Org'), false)
  assert.equal(isRepoPublic('Example-Org', 'public-repo'), false)
  assert.equal(isRepoPrivateOrUnknown('Example-Org', 'public-repo'), true)

  const db = openVowenState()
  const ttlMs = 4 * 60 * 60 * 1000
  db.prepare(
    'INSERT OR REPLACE INTO private_repo_roster (owner, fetched_at, private_names_json) VALUES (?, ?, ?)',
  ).run('example-org', now - 1000, JSON.stringify(['Secret-Repo']))
  db.prepare(
    'INSERT OR REPLACE INTO private_repo_roster (owner, fetched_at, private_names_json) VALUES (?, ?, ?)',
  ).run('stale-org', now - ttlMs - 1, JSON.stringify([]))

  assert.equal(rosterIsFresh('Example-Org'), true)
  assert.equal(rosterIsFresh('stale-org'), false)

  assert.equal(isRepoPublic('Example-Org', 'secret-repo'), false)
  assert.equal(isRepoPrivateOrUnknown('Example-Org', 'secret-repo'), true)
  assert.equal(isRepoPublic('Example-Org', 'open-repo'), true)
  assert.equal(isRepoPrivateOrUnknown('Example-Org', 'open-repo'), false)

  assert.equal(isRepoPublic('stale-org', 'open-repo'), false)
  assert.equal(isRepoPrivateOrUnknown('stale-org', 'open-repo'), true)
})

test('refreshOwnerRoster and forceRefreshOwnerRoster handle orgs, users fallback, empty stdout, and failure', async t => {
  useTempStateDb(t)
  const now = 1_700_000_000_000
  t.mock.method(Date, 'now', () => now)

  const calls: string[][] = []
  mockState.spawnSync = (_cmd, args) => {
    calls.push([...args])
    return { status: 0, stdout: 'priv-a\n  priv-b  \n\n' }
  }
  assert.equal(await refreshOwnerRoster('MyOrg'), true)
  assert.equal(calls.length, 1)
  assert.ok(calls[0]?.includes('orgs/MyOrg/repos'))
  assert.equal(isRepoPublic('myorg', 'priv-a'), false)
  assert.equal(isRepoPublic('myorg', 'pub-c'), true)

  calls.length = 0
  mockState.spawnSync = (_cmd, args) => {
    calls.push([...args])
    if (args.includes('orgs/MyUser/repos')) {
      return { status: 1, stdout: '' }
    }
    return { status: 0, stdout: '' }
  }
  assert.equal(await forceRefreshOwnerRoster('MyUser'), true)
  assert.equal(calls.length, 2)
  assert.equal(isRepoPublic('myuser', 'anything'), true)

  mockState.spawnSync = () => ({ status: 1, stdout: '' })
  assert.equal(await refreshOwnerRoster('FailOrg'), false)
})

test('setupRosterDb skips fresh owners and reports refreshed or failed owners', async t => {
  useTempStateDb(t)
  const now = 1_700_000_000_000
  t.mock.method(Date, 'now', () => now)

  mockState.spawnSync = () => ({ status: 1, stdout: '' })
  assert.deepEqual(await setupRosterDb(), {
    success: false,
    refreshed: [],
    failed: ['example-org'],
  })

  mockState.spawnSync = () => ({ status: 0, stdout: 'private-1\n' })
  assert.deepEqual(await setupRosterDb(), {
    success: true,
    refreshed: ['example-org'],
    failed: [],
  })

  mockState.spawnSync = () => {
    throw new Error('should not spawn when fresh')
  }
  assert.deepEqual(await setupRosterDb(), {
    success: true,
    refreshed: [],
    failed: [],
  })
})

test('getRosterStats returns formatted owner stats', t => {
  useTempStateDb(t)
  const now = 1_700_000_000_000
  t.mock.method(Date, 'now', () => now)

  const db = openVowenState()
  db.prepare(
    'INSERT OR REPLACE INTO private_repo_roster (owner, fetched_at, private_names_json) VALUES (?, ?, ?)',
  ).run('example-org', now - 5000, JSON.stringify(['a', 'b']))
  db.prepare(
    'INSERT OR REPLACE INTO private_repo_roster (owner, fetched_at, private_names_json) VALUES (?, ?, ?)',
  ).run('old-org', now - 5 * 60 * 60 * 1000, JSON.stringify([]))

  const stats = getRosterStats()
  assert.equal(stats.owners.length, 2)
  const fresh = stats.owners.find(o => o.owner === 'example-org')
  const stale = stats.owners.find(o => o.owner === 'old-org')
  assert.deepEqual(
    { ...fresh },
    {
      owner: 'example-org',
      privateCount: 2,
      fetchedAt: now - 5000,
      ageMs: 5000,
      fresh: true,
    },
  )
  assert.deepEqual(
    { ...stale },
    {
      owner: 'old-org',
      privateCount: 0,
      fetchedAt: now - 5 * 60 * 60 * 1000,
      ageMs: 5 * 60 * 60 * 1000,
      fresh: false,
    },
  )
})
