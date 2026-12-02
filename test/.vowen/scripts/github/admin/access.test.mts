import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import type { RepositoryAdminCredential } from '../../../../../.vowen/scripts/github/admin/access.mts'
import {
  clearPath,
  setPath,
} from '../../../../../.vowen/scripts/paths/runtime.mts'
import {
  closeVowenState,
  openVowenState,
  PUSH_PERMISSION_TTL_MS,
} from '../../../../../.vowen/scripts/state/db.mts'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface SpawnMockResult {
  error?: Error | undefined
  status: number | null
  stdout?: string | null | undefined
}

interface SpawnMockState {
  calls: SpawnCall[]
  handler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => SpawnMockResult
}

const ACCESS_URL = new URL(
  '../../../../../.vowen/scripts/github/admin/access.mts',
  import.meta.url,
).href
const CHILD_PROCESS_URL = new URL(
  '../../../../../.vowen/scripts/process/child-process.mts',
  import.meta.url,
).href
const MOCK_CHILD_PROCESS_URL = `${CHILD_PROCESS_URL}?vowen-github-admin-access-mock`
const MOCK_KEY = Symbol.for('vowen.test.githubAdminAccessMocks')

const mockState: SpawnMockState = {
  calls: [],
  handler: () => ({ status: 1, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_CHILD_PROCESS_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubAdminAccessMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.calls.push({ command, args, options })
            return state.handler(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === ACCESS_URL &&
      specifier === '../../process/child-process.mts'
    ) {
      return {
        shortCircuit: true,
        url: MOCK_CHILD_PROCESS_URL,
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  adminAccessIsFresh,
  captureRepositoryAdminCredential,
  parseRepositoryAdminAccess,
  readOrganizationAdminAccess,
  readRepositoryAdminAccess,
  rememberRepositoryAdminAccess,
} = await import('../../../../../.vowen/scripts/github/admin/access.mts')

function withTempStateDb(t: test.TestContext): void {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-github-access-'))
  closeVowenState()
  setPath('socket-state-dir', dir)
  t.after(() => {
    closeVowenState()
    clearPath('socket-state-dir')
    rmSync(dir, { recursive: true, force: true })
  })
}

function setTempEnv(
  t: test.TestContext,
  updates: Record<string, string | undefined>,
): void {
  const previous = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(updates)) {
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

function resetSpawnMock(handler: SpawnMockState['handler']): void {
  mockState.calls.length = 0
  mockState.handler = handler
}

function makeCredential(
  host = 'github.com',
  token = 'tok-secret',
): RepositoryAdminCredential {
  const envKey = host === 'github.com' ? 'GH_TOKEN' : 'GH_ENTERPRISE_TOKEN'
  return {
    identity: crypto
      .createHash('sha256')
      .update(host)
      .update('\0')
      .update(token)
      .digest('hex'),
    environment: {
      GH_HOST: host,
      [envKey]: token,
    },
  }
}

test('adminAccessIsFresh validates finite bounds, future timestamps, and TTL', () => {
  const now = 1_700_000_000_000
  assert.equal(adminAccessIsFresh(Number.NaN, now), false)
  assert.equal(adminAccessIsFresh(Number.POSITIVE_INFINITY, now), false)
  assert.equal(adminAccessIsFresh(now + 1, now), false)
  assert.equal(adminAccessIsFresh(now - PUSH_PERMISSION_TTL_MS, now), false)
  assert.equal(adminAccessIsFresh(now - PUSH_PERMISSION_TTL_MS + 1, now), true)
  assert.equal(adminAccessIsFresh(now, now), true)
})

test('captureRepositoryAdminCredential resolves github.com and enterprise tokens', t => {
  setTempEnv(t, {
    GH_TOKEN: undefined,
    GITHUB_TOKEN: undefined,
    GH_ENTERPRISE_TOKEN: undefined,
    GITHUB_ENTERPRISE_TOKEN: undefined,
  })

  assert.equal(captureRepositoryAdminCredential('github.com'), undefined)
  assert.equal(captureRepositoryAdminCredential('ghe.example.com'), undefined)

  process.env['GITHUB_TOKEN'] = 'fallback-gh-token'
  const githubFromFallback = captureRepositoryAdminCredential('github.com')
  assert.ok(githubFromFallback)
  assert.equal(githubFromFallback.environment['GH_HOST'], 'github.com')
  assert.equal(githubFromFallback.environment['GH_TOKEN'], 'fallback-gh-token')

  process.env['GH_TOKEN'] = 'primary-gh-token'
  const githubFromPrimary = captureRepositoryAdminCredential('github.com')
  assert.ok(githubFromPrimary)
  assert.equal(githubFromPrimary.environment['GH_TOKEN'], 'primary-gh-token')
  assert.equal(
    githubFromPrimary.identity,
    crypto
      .createHash('sha256')
      .update('github.com\0primary-gh-token')
      .digest('hex'),
  )

  process.env['GITHUB_ENTERPRISE_TOKEN'] = 'fallback-ghe-token'
  const gheFromFallback = captureRepositoryAdminCredential('ghe.example.com')
  assert.ok(gheFromFallback)
  assert.equal(gheFromFallback.environment['GH_HOST'], 'ghe.example.com')
  assert.equal(
    gheFromFallback.environment['GH_ENTERPRISE_TOKEN'],
    'fallback-ghe-token',
  )

  process.env['GH_ENTERPRISE_TOKEN'] = 'primary-ghe-token'
  const gheFromPrimary = captureRepositoryAdminCredential('ghe.example.com')
  assert.ok(gheFromPrimary)
  assert.equal(
    gheFromPrimary.environment['GH_ENTERPRISE_TOKEN'],
    'primary-ghe-token',
  )
})

test('parseRepositoryAdminAccess validates shapes and normalizes fields', () => {
  const config = {
    host: 'github.com',
    repository: 'Acme/Widget',
    login: 'octocat',
    now: 1234,
  }

  assert.equal(parseRepositoryAdminAccess(null, config), undefined)
  assert.equal(parseRepositoryAdminAccess('not-an-object', config), undefined)
  assert.equal(
    parseRepositoryAdminAccess(
      {
        full_name: 'other/repo',
        permissions: { admin: true },
        default_branch: 'main',
        visibility: 'public',
      },
      config,
    ),
    undefined,
  )
  assert.equal(
    parseRepositoryAdminAccess(
      {
        full_name: 'acme/widget',
        permissions: { admin: 'yes' },
        default_branch: 'main',
        visibility: 'public',
      },
      config,
    ),
    undefined,
  )
  assert.equal(
    parseRepositoryAdminAccess(
      {
        full_name: 'acme/widget',
        permissions: { admin: true },
        default_branch: '',
        visibility: 'public',
      },
      config,
    ),
    undefined,
  )
  assert.equal(
    parseRepositoryAdminAccess(
      {
        full_name: 'acme/widget',
        permissions: { admin: true },
        default_branch: 'main',
        visibility: 'secret',
      },
      config,
    ),
    undefined,
  )

  for (const visibility of ['public', 'private', 'internal'] as const) {
    assert.deepEqual(
      parseRepositoryAdminAccess(
        {
          full_name: 'ACME/WIDGET',
          permissions: { admin: visibility === 'public' },
          default_branch: 'main',
          visibility,
        },
        config,
      ),
      {
        admin: visibility === 'public',
        branch: 'main',
        checkedAt: 1234,
        host: 'github.com',
        login: 'octocat',
        repository: 'acme/widget',
        repositoryAdmin: visibility === 'public',
        visibility,
      },
    )
  }
})

test('readOrganizationAdminAccess handles credentials, login failures, graphql parsing, and cache', t => {
  withTempStateDb(t)
  setTempEnv(t, {
    GH_TOKEN: undefined,
    GITHUB_TOKEN: undefined,
    GH_ENTERPRISE_TOKEN: undefined,
    GITHUB_ENTERPRISE_TOKEN: undefined,
  })
  resetSpawnMock(() => ({ status: 1, stdout: '' }))

  // Missing credential from env
  assert.equal(
    readOrganizationAdminAccess({
      host: 'github.com',
      organization: 'Acme',
    }),
    undefined,
  )

  // Host mismatch on provided credential
  const gheCredential = makeCredential('ghe.example.com')
  assert.equal(
    readOrganizationAdminAccess({
      credential: gheCredential,
      host: 'github.com',
      organization: 'Acme',
    }),
    undefined,
  )

  const credential = makeCredential('github.com')
  const now = 1_700_000_100_000

  // Login fails due to spawn error
  resetSpawnMock(() => ({
    error: new Error('enoent'),
    status: null,
    stdout: '',
  }))
  assert.equal(
    readOrganizationAdminAccess({
      credential,
      host: 'github.com',
      organization: 'Acme',
      now,
    }),
    undefined,
  )

  // Login returns literal 'null' or null stdout
  resetSpawnMock(() => ({ status: 0, stdout: 'null\n' }))
  assert.equal(
    readOrganizationAdminAccess({
      credential,
      host: 'github.com',
      organization: 'Acme',
      now,
    }),
    undefined,
  )
  resetSpawnMock(() => ({ status: 0, stdout: null }))
  assert.equal(
    readOrganizationAdminAccess({
      credential,
      host: 'github.com',
      organization: 'Acme',
      now,
    }),
    undefined,
  )

  // Login succeeds, graphql command fails
  resetSpawnMock((_cmd, args) => {
    if (args.includes('user')) {
      return { status: 0, stdout: '  octocat \n' }
    }
    return { status: 1, stdout: '' }
  })
  assert.equal(
    readOrganizationAdminAccess({
      credential,
      host: 'github.com',
      organization: 'Acme',
      now,
    }),
    undefined,
  )

  // Login cached from previous call; graphql returns invalid JSON (caught)
  resetSpawnMock(() => ({ status: 0, stdout: '{invalid' }))
  assert.equal(
    readOrganizationAdminAccess({
      credential,
      host: 'github.com',
      organization: 'Acme',
      now: now + 1000,
    }),
    undefined,
  )
  assert.equal(mockState.calls.length, 1)

  // GraphQL returns null / missing organization / missing boolean fields
  for (const payload of [
    null,
    { data: { organization: null } },
    { data: { organization: { enterprise: null } } },
  ]) {
    resetSpawnMock(() => ({ status: 0, stdout: JSON.stringify(payload) }))
    assert.equal(
      readOrganizationAdminAccess({
        credential,
        host: 'github.com',
        organization: 'Acme',
        now: now + 1000,
      }),
      undefined,
    )
  }

  // Only viewerCanAdminister present (enterprise omitted)
  resetSpawnMock(() => ({
    status: 0,
    stdout: JSON.stringify({
      data: { organization: { viewerCanAdminister: true } },
    }),
  }))
  assert.deepEqual(
    readOrganizationAdminAccess({
      credential,
      host: 'GitHub.com',
      organization: 'Acme',
      now: now + 1000,
    }),
    {
      admin: true,
      checkedAt: now + 1000,
      host: 'github.com',
      login: 'octocat',
      organization: 'acme',
      organizationAdmin: true,
    },
  )

  // Cache hit without spawning gh
  resetSpawnMock(() => {
    throw new Error('should not spawn when cached')
  })
  assert.deepEqual(
    readOrganizationAdminAccess({
      credential,
      host: 'github.com',
      organization: 'acme',
      now: now + 2000,
    }),
    {
      admin: true,
      checkedAt: now + 1000,
      host: 'github.com',
      login: 'octocat',
      organization: 'acme',
      organizationAdmin: true,
    },
  )

  // Refresh bypasses cache; only enterprise.viewerIsAdmin boolean present
  resetSpawnMock(() => ({
    status: 0,
    stdout: JSON.stringify({
      data: {
        organization: {
          viewerCanAdminister: null,
          enterprise: { viewerIsAdmin: false },
        },
      },
    }),
  }))
  assert.deepEqual(
    readOrganizationAdminAccess({
      credential,
      host: 'github.com',
      organization: 'Acme',
      refresh: true,
      now: now + 3000,
    }),
    {
      admin: false,
      checkedAt: now + 3000,
      enterpriseAdmin: false,
      host: 'github.com',
      login: 'octocat',
      organization: 'acme',
    },
  )

  // Both viewerCanAdminister=false and enterprise.viewerIsAdmin=true -> admin=true
  resetSpawnMock(() => ({
    status: 0,
    stdout: JSON.stringify({
      data: {
        organization: {
          viewerCanAdminister: false,
          enterprise: { viewerIsAdmin: true },
        },
      },
    }),
  }))
  assert.deepEqual(
    readOrganizationAdminAccess({
      credential,
      host: 'github.com',
      organization: 'Acme',
      refresh: true,
      now: now + 4000,
    }),
    {
      admin: true,
      checkedAt: now + 4000,
      enterpriseAdmin: true,
      host: 'github.com',
      login: 'octocat',
      organization: 'acme',
      organizationAdmin: false,
    },
  )
})

test('readRepositoryAdminAccess handles caching, org admin escalation, and failures', t => {
  withTempStateDb(t)
  setTempEnv(t, {
    GH_TOKEN: 'env-token',
    GITHUB_TOKEN: undefined,
    GH_ENTERPRISE_TOKEN: undefined,
    GITHUB_ENTERPRISE_TOKEN: undefined,
  })
  const now = 1_700_000_200_000

  // Missing credential
  delete process.env['GH_TOKEN']
  assert.equal(
    readRepositoryAdminAccess({
      host: 'github.com',
      owner: 'acme',
      repo: 'widget',
    }),
    undefined,
  )

  // Host mismatch on provided credential
  assert.equal(
    readRepositoryAdminAccess({
      credential: makeCredential('ghe.example.com'),
      host: 'github.com',
      owner: 'acme',
      repo: 'widget',
    }),
    undefined,
  )

  process.env['GH_TOKEN'] = 'env-token'
  // Login fails
  resetSpawnMock(() => ({ status: 1, stdout: '' }))
  assert.equal(
    readRepositoryAdminAccess({
      host: 'github.com',
      owner: 'acme',
      repo: 'widget',
      now,
    }),
    undefined,
  )

  // Repo endpoint fails
  resetSpawnMock((_cmd, args) => {
    if (args.includes('user')) {
      return { status: 0, stdout: 'octocat' }
    }
    return { status: 1, stdout: '' }
  })
  assert.equal(
    readRepositoryAdminAccess({
      host: 'github.com',
      owner: 'acme',
      repo: 'widget',
      now,
    }),
    undefined,
  )

  // Repo endpoint returns invalid JSON -> caught
  resetSpawnMock(() => ({ status: 0, stdout: 'not-json' }))
  assert.equal(
    readRepositoryAdminAccess({
      host: 'github.com',
      owner: 'acme',
      repo: 'widget',
      now: now + 100,
    }),
    undefined,
  )

  // Repo endpoint returns unparseable payload -> undefined
  resetSpawnMock(() => ({ status: 0, stdout: JSON.stringify({ id: 1 }) }))
  assert.equal(
    readRepositoryAdminAccess({
      host: 'github.com',
      owner: 'acme',
      repo: 'widget',
      now: now + 100,
    }),
    undefined,
  )

  // Direct repository admin=true skips org lookup and caches result
  resetSpawnMock((_cmd, args) => {
    if (args.includes('repos/acme/widget')) {
      return {
        status: 0,
        stdout: JSON.stringify({
          full_name: 'acme/widget',
          permissions: { admin: true },
          default_branch: 'main',
          visibility: 'private',
        }),
      }
    }
    throw new Error(`unexpected gh args: ${args.join(' ')}`)
  })
  assert.deepEqual(
    readRepositoryAdminAccess({
      host: 'GitHub.com',
      owner: 'Acme',
      repo: 'Widget',
      now: now + 100,
    }),
    {
      admin: true,
      branch: 'main',
      checkedAt: now + 100,
      host: 'github.com',
      login: 'octocat',
      repository: 'acme/widget',
      repositoryAdmin: true,
      visibility: 'private',
    },
  )

  // Cache hit when fresh and refresh is falsy
  resetSpawnMock(() => {
    throw new Error('should use cache')
  })
  assert.deepEqual(
    readRepositoryAdminAccess({
      host: 'github.com',
      owner: 'acme',
      repo: 'widget',
      now: now + 200,
    }),
    {
      admin: true,
      branch: 'main',
      checkedAt: now + 100,
      host: 'github.com',
      login: 'octocat',
      repository: 'acme/widget',
      repositoryAdmin: true,
      visibility: 'private',
    },
  )

  // repositoryAdmin=false escalates via organizationAdmin/enterpriseAdmin
  resetSpawnMock((_cmd, args) => {
    if (args.includes('repos/acme/widget')) {
      return {
        status: 0,
        stdout: JSON.stringify({
          full_name: 'acme/widget',
          permissions: { admin: false },
          default_branch: 'main',
          visibility: 'internal',
        }),
      }
    }
    if (args.includes('graphql')) {
      return {
        status: 0,
        stdout: JSON.stringify({
          data: {
            organization: {
              viewerCanAdminister: false,
              enterprise: { viewerIsAdmin: true },
            },
          },
        }),
      }
    }
    throw new Error(`unexpected gh args: ${args.join(' ')}`)
  })
  assert.deepEqual(
    readRepositoryAdminAccess({
      host: 'github.com',
      owner: 'acme',
      repo: 'widget',
      refresh: true,
      now: now + 300,
    }),
    {
      admin: true,
      branch: 'main',
      checkedAt: now + 300,
      enterpriseAdmin: true,
      host: 'github.com',
      login: 'octocat',
      organizationAdmin: false,
      repository: 'acme/widget',
      repositoryAdmin: false,
      visibility: 'internal',
    },
  )

  // repositoryAdmin=false and org lookup unavailable -> admin=false without org/enterprise fields
  resetSpawnMock((_cmd, args) => {
    if (args.includes('user')) {
      return { status: 0, stdout: 'octocat' }
    }
    if (args.includes('repos/acme/other')) {
      return {
        status: 0,
        stdout: JSON.stringify({
          full_name: 'acme/other',
          permissions: { admin: false },
          default_branch: 'trunk',
          visibility: 'public',
        }),
      }
    }
    return { status: 1, stdout: '' }
  })
  assert.deepEqual(
    readRepositoryAdminAccess({
      host: 'github.com',
      owner: 'acme',
      repo: 'other',
      now: now + PUSH_PERMISSION_TTL_MS + 1000,
    }),
    {
      admin: false,
      branch: 'trunk',
      checkedAt: now + PUSH_PERMISSION_TTL_MS + 1000,
      host: 'github.com',
      login: 'octocat',
      repository: 'acme/other',
      repositoryAdmin: false,
      visibility: 'public',
    },
  )
})

test('rememberRepositoryAdminAccess stores cache entries and handles guard/error cases', t => {
  withTempStateDb(t)
  const now = 1_700_000_300_000
  const credential = makeCredential('github.com')

  // Empty identity returns early
  resetSpawnMock(() => {
    throw new Error('should not spawn')
  })
  rememberRepositoryAdminAccess(
    { host: 'github.com', owner: 'acme', repo: 'widget', now },
    { admin: true, branch: 'main', visibility: 'public' },
    { identity: '', environment: { GH_HOST: 'github.com' } },
  )

  // Login failure returns early without caching
  resetSpawnMock(() => ({ status: 1, stdout: '' }))
  rememberRepositoryAdminAccess(
    { host: 'github.com', owner: 'acme', repo: 'widget', now },
    { admin: true, branch: 'main', visibility: 'public' },
    credential,
  )

  // Successful login remembers record and readRepositoryAdminAccess hits cache
  resetSpawnMock(() => ({ status: 0, stdout: 'octocat' }))
  rememberRepositoryAdminAccess(
    { host: 'GitHub.com', owner: 'Acme', repo: 'Widget', now },
    {
      admin: true,
      branch: 'main',
      enterpriseAdmin: false,
      organizationAdmin: true,
      visibility: 'private',
    },
    credential,
  )

  resetSpawnMock(() => {
    throw new Error('should read from remembered cache')
  })
  assert.deepEqual(
    readRepositoryAdminAccess({
      credential,
      host: 'github.com',
      owner: 'acme',
      repo: 'widget',
      now: now + 100,
    }),
    {
      admin: true,
      branch: 'main',
      checkedAt: now,
      enterpriseAdmin: false,
      host: 'github.com',
      login: 'octocat',
      organizationAdmin: true,
      repository: 'acme/widget',
      repositoryAdmin: true,
      visibility: 'private',
    },
  )

  // Explicit repositoryAdmin overrides fallback to value.admin, and default now works
  resetSpawnMock((_cmd, args) => {
    if (args.includes('user')) {
      return { status: 0, stdout: 'octocat' }
    }
    throw new Error(`unexpected gh args: ${args.join(' ')}`)
  })
  rememberRepositoryAdminAccess(
    { host: 'github.com', owner: 'acme', repo: 'second' },
    {
      admin: true,
      branch: 'main',
      repositoryAdmin: false,
      visibility: 'public',
    },
    credential,
  )
  resetSpawnMock(() => {
    throw new Error('should read second entry from remembered cache')
  })
  const second = readRepositoryAdminAccess({
    credential,
    host: 'github.com',
    owner: 'acme',
    repo: 'second',
  })
  assert.equal(second?.admin, true)
  assert.equal(second?.repositoryAdmin, false)

  // Corrupt JSON in SQLite cache row triggers catch block cleanly without throwing
  const db = openVowenState()
  db.prepare(
    'UPDATE github_admin_access SET value_json = ? WHERE identity = ? AND repository = ?',
  ).run('{bad-json', credential.identity, '')
  assert.doesNotThrow(() =>
    rememberRepositoryAdminAccess(
      { host: 'github.com', owner: 'acme', repo: 'widget', now },
      { admin: true, branch: 'main', visibility: 'public' },
      credential,
    ),
  )
})
