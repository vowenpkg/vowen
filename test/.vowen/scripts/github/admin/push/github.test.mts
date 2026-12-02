import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type {
  OrganizationAdminAccess,
  RepositoryAdminCredential,
} from '../../../../../../.vowen/scripts/github/admin/access.mts'
import type { GhApiResponse } from '../../../../../../.vowen/scripts/github/admin/push/github.mts'

interface SpawnSyncCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface RememberCall {
  config: unknown
  value: unknown
  credential: RepositoryAdminCredential
}

interface GithubMockState {
  credential: RepositoryAdminCredential | undefined
  organizationAccess: OrganizationAdminAccess | undefined
  organizationAccessCalls: unknown[]
  rememberCalls: RememberCall[]
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code: number | null
    signal: null
    stdout: string | null | undefined
    stderr: string | null | undefined
  }>
  spawnSyncCalls: SpawnSyncCall[]
  spawnSyncHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => {
    status: number | null
    stdout: string | null | undefined
    stderr: string | null | undefined
  }
}

const MOCK_KEY = Symbol.for('vowen.test.adminPushGithubMocks')
const mockState: GithubMockState = {
  credential: undefined,
  organizationAccess: undefined,
  organizationAccessCalls: [],
  rememberCalls: [],
  spawnCalls: [],
  spawnHandler: async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  }),
  spawnSyncCalls: [],
  spawnSyncHandler: () => ({
    status: 0,
    stdout: '',
    stderr: '',
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:github-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminPushGithubMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
          export function spawnSync(command, args = [], options = {}) {
            state.spawnSyncCalls.push({ command, args, options })
            return state.spawnSyncHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:github-access') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminPushGithubMocks')]
          export function captureRepositoryAdminCredential() {
            return state.credential
          }
          export function readOrganizationAdminAccess(config) {
            state.organizationAccessCalls.push(config)
            return state.organizationAccess
          }
          export function rememberRepositoryAdminAccess(config, value, credential) {
            state.rememberCalls.push({ config, value, credential })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/github/admin/push/github.mts',
      )
    ) {
      if (specifier === '../../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:github-child-process' }
      }
      if (specifier === '../access.mts') {
        return { shortCircuit: true, url: 'mock:github-access' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  AdminPushGithubError,
  parseGhApiIncludedResponse,
  patchAdminPushProperties,
  readAdminPushRepository,
  readAdminPushRepositoryAndRulesetList,
  resolveRepositoryVisibilityFromHeadStatus,
  verifyAdminPushPullRequestRule,
} =
  await import('../../../../../../.vowen/scripts/github/admin/push/github.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.credential = undefined
  mockState.organizationAccess = undefined
  mockState.organizationAccessCalls.length = 0
  mockState.rememberCalls.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnSyncCalls.length = 0
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  })
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: '',
    stderr: '',
  })
}

function httpResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = { 'Content-Type': 'application/json' },
): string {
  const headerEntries = Object.entries(headers)
  const headerLines = (
    headerEntries.length > 0 ? headerEntries : [['X-Ok', '1']]
  )
    .map(([key, value]) => `${key}: ${value}`)
    .join('\r\n')
  const serializedBody = typeof body === 'string' ? body : JSON.stringify(body)
  return `HTTP/2 ${status}\r\n${headerLines}\r\n\r\n${serializedBody}`
}

function makeRepoPayload(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    full_name: 'Acme/Widget',
    default_branch: 'main',
    visibility: 'public',
    permissions: { admin: true },
    custom_properties: {
      tier: 'core',
      nullable: null,
      ignoredNum: 42,
      ignoredBool: false,
    },
    ...overrides,
  }
}

function makeManagedRuleset(id = 77) {
  return {
    id,
    name: 'vowen-main-protection',
    source_type: 'Repository',
    target: 'branch',
    enforcement: 'active',
    conditions: {
      ref_name: {
        include: ['~DEFAULT_BRANCH'],
        exclude: [],
      },
    },
    rules: [
      {
        type: 'pull_request',
        parameters: {
          required_approving_review_count: 1,
          dismiss_stale_reviews_on_push: false,
          require_last_push_approval: false,
          require_code_owner_review: false,
          required_review_thread_resolution: true,
        },
      },
    ],
    bypass_actors: [
      {
        actor_id: 5,
        actor_type: 'RepositoryRole',
        bypass_mode: 'always',
      },
    ],
  }
}

const baseConfig = { host: 'github.com', owner: 'acme', repo: 'widget' }

test('AdminPushGithubError stores status and headers', () => {
  const err = new AdminPushGithubError('boom', 403, { 'x-test': '1' })
  assert.equal(err.name, 'AdminPushGithubError')
  assert.equal(err.message, 'boom')
  assert.equal(err.status, 403)
  assert.deepEqual(err.headers, { 'x-test': '1' })
})

test('resolveRepositoryVisibilityFromHeadStatus maps HTTP statuses and rejects unexpected codes', () => {
  assert.equal(
    resolveRepositoryVisibilityFromHeadStatus(200, 'https://github.com/a/b'),
    'public',
  )
  assert.equal(
    resolveRepositoryVisibilityFromHeadStatus(299, 'https://github.com/a/b'),
    'public',
  )
  assert.equal(
    resolveRepositoryVisibilityFromHeadStatus(404, 'https://github.com/a/b'),
    'private',
  )
  assert.throws(
    () =>
      resolveRepositoryVisibilityFromHeadStatus(301, 'https://github.com/a/b'),
    /Saw: HTTP 301; wanted HTTP 2xx or 404/,
  )
  assert.throws(
    () =>
      resolveRepositoryVisibilityFromHeadStatus(0, 'https://github.com/a/b'),
    /Saw: HTTP unknown; wanted HTTP 2xx or 404/,
  )
})

test('parseGhApiIncludedResponse parses headers and body or returns undefined', () => {
  assert.equal(parseGhApiIncludedResponse('not-http'), undefined)
  const parsed = parseGhApiIncludedResponse(
    'HTTP/1.1 200 OK\nContent-Type: application/json\nmalformed-line\nX-Custom:  val  \n\n{"ok":true}',
  )
  assert.equal(parsed?.status, 200)
  assert.equal(parsed?.body, '{"ok":true}')
  assert.deepEqual(
    { ...parsed?.headers },
    {
      'content-type': 'application/json',
      'x-custom': 'val',
    },
  )
})

test('readAdminPushRepository parses repository payload and properties with runGh', () => {
  resetMocks()
  const repo = readAdminPushRepository(baseConfig, {
    runGh: args => {
      assert.deepEqual(args, [
        'api',
        '--include',
        '--hostname',
        'github.com',
        'repos/acme/widget',
      ])
      return {
        status: 0,
        stdout: httpResponse(200, makeRepoPayload()),
        stderr: '',
      }
    },
  })

  assert.equal(repo.admin, true)
  assert.equal(repo.repositoryAdmin, true)
  assert.equal(repo.branch, 'main')
  assert.equal(repo.host, 'github.com')
  assert.equal(repo.owner, 'acme')
  assert.equal(repo.repo, 'widget')
  assert.equal(repo.visibility, 'public')
  assert.deepEqual({ ...repo.properties }, { tier: 'core', nullable: null })
})

test('readAdminPushRepository handles visibility readers and curl fallback', () => {
  resetMocks()
  const viaCustomReader = readAdminPushRepository(baseConfig, {
    readVisibility: () => 'internal',
    runGh: () => ({
      status: 0,
      stdout: httpResponse(
        200,
        makeRepoPayload({ permissions: undefined, visibility: undefined }),
      ),
      stderr: '',
    }),
  })
  assert.equal(viaCustomReader.admin, false)
  assert.equal(viaCustomReader.visibility, 'internal')

  // Curl fallback returning 200 -> public
  mockState.spawnSyncHandler = command => {
    assert.equal(command, 'curl')
    return { status: 0, stdout: 'HTTP/2 200\n\n200\n', stderr: '' }
  }
  const viaCurl200 = readAdminPushRepository(baseConfig, {
    runGh: () => ({
      status: 0,
      stdout: httpResponse(200, makeRepoPayload({ visibility: undefined })),
      stderr: '',
    }),
  })
  assert.equal(viaCurl200.visibility, 'public')

  // Curl fallback returning 404 -> private
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: '404',
    stderr: '',
  })
  const viaCurl404 = readAdminPushRepository(baseConfig, {
    runGh: () => ({
      status: 0,
      stdout: httpResponse(200, makeRepoPayload({ visibility: undefined })),
      stderr: '',
    }),
  })
  assert.equal(viaCurl404.visibility, 'private')

  // Curl fallback returning null stdout -> status 0 -> HTTP unknown error
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: null,
    stderr: '',
  })
  assert.throws(
    () =>
      readAdminPushRepository(baseConfig, {
        runGh: () => ({
          status: 0,
          stdout: httpResponse(200, makeRepoPayload({ visibility: undefined })),
          stderr: '',
        }),
      }),
    /Repository visibility check failed.*HTTP unknown/,
  )

  // Curl fallback exiting non-zero with stderr
  mockState.spawnSyncHandler = () => ({
    status: 7,
    stdout: '',
    stderr: 'connect refused\n',
  })
  assert.throws(
    () =>
      readAdminPushRepository(baseConfig, {
        runGh: () => ({
          status: 0,
          stdout: httpResponse(200, makeRepoPayload({ visibility: undefined })),
          stderr: '',
        }),
      }),
    /Repository visibility check failed.*connect refused/,
  )

  // Curl fallback exiting null with empty stderr
  mockState.spawnSyncHandler = () => ({
    status: null,
    stdout: '',
    stderr: null,
  })
  assert.throws(
    () =>
      readAdminPushRepository(baseConfig, {
        runGh: () => ({
          status: 0,
          stdout: httpResponse(200, makeRepoPayload({ visibility: undefined })),
          stderr: '',
        }),
      }),
    /Repository visibility check failed.*curl exit 1/,
  )
})

test('readAdminPushRepository rejects invalid repository JSON and shapes', () => {
  resetMocks()
  const callWithBody = (body: string) =>
    readAdminPushRepository(baseConfig, {
      runGh: () => ({
        status: 0,
        stdout: httpResponse(200, body),
        stderr: '',
      }),
    })

  assert.throws(
    () => callWithBody('{bad-json'),
    /Repository response is invalid JSON/,
  )
  assert.throws(() => callWithBody('null'), /non-object response/)
  assert.throws(() => callWithBody('[]'), /non-object response/)
  assert.throws(
    () =>
      callWithBody(
        JSON.stringify(makeRepoPayload({ full_name: 'other/repo' })),
      ),
    /Repository identity changed/,
  )
  assert.throws(
    () =>
      callWithBody(JSON.stringify(makeRepoPayload({ visibility: 'secret' }))),
    /Repository response lacks required settings/,
  )
  assert.throws(
    () => callWithBody(JSON.stringify(makeRepoPayload({ default_branch: '' }))),
    /Repository response lacks required settings/,
  )
  assert.throws(
    () =>
      callWithBody(JSON.stringify(makeRepoPayload({ custom_properties: [] }))),
    /Repository response lacks required settings/,
  )
  assert.throws(
    () =>
      callWithBody(
        JSON.stringify(makeRepoPayload({ custom_properties: null })),
      ),
    /Repository response lacks required settings/,
  )
})

test('readAdminPushRepository uses defaultGhRunner and credential/organization access flow', () => {
  resetMocks()
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: httpResponse(200, makeRepoPayload()),
    stderr: '',
  })

  // No credential
  const noCredRepo = readAdminPushRepository(baseConfig)
  assert.equal(noCredRepo.admin, true)
  assert.equal(mockState.rememberCalls.length, 0)
  assert.equal(
    (mockState.spawnSyncCalls[0]?.options['env'] as Record<string, string>)?.[
      'GH_PROMPT_DISABLED'
    ],
    '1',
  )

  // With credential and admin: true
  resetMocks()
  const credential: RepositoryAdminCredential = {
    identity: 'id-1',
    environment: { GH_TOKEN: 'tok', GH_HOST: 'github.com' },
  }
  mockState.credential = credential
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: httpResponse(
      200,
      makeRepoPayload({ permissions: { admin: true } }),
    ),
    stderr: '',
  })
  const adminRepo = readAdminPushRepository(baseConfig)
  assert.equal(adminRepo.admin, true)
  assert.equal(mockState.organizationAccessCalls.length, 0)
  assert.equal(mockState.rememberCalls.length, 1)

  // With credential and admin: false, org admin resolves true
  resetMocks()
  mockState.credential = credential
  mockState.organizationAccess = {
    admin: true,
    checkedAt: 1,
    enterpriseAdmin: false,
    host: 'github.com',
    login: 'alice',
    organization: 'acme',
    organizationAdmin: true,
  }
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: httpResponse(
      200,
      makeRepoPayload({ permissions: { admin: false } }),
    ),
    stderr: '',
  })
  const orgAdminRepo = readAdminPushRepository(baseConfig)
  assert.equal(orgAdminRepo.admin, true)
  assert.equal(orgAdminRepo.organizationAdmin, true)
  assert.equal(orgAdminRepo.enterpriseAdmin, false)
  assert.equal(mockState.organizationAccessCalls.length, 1)
  assert.equal(mockState.rememberCalls.length, 1)

  // With credential and admin: false, org admin undefined
  resetMocks()
  mockState.credential = credential
  mockState.organizationAccess = undefined
  mockState.spawnSyncHandler = () => ({
    status: 0,
    stdout: httpResponse(
      200,
      makeRepoPayload({ permissions: { admin: false } }),
    ),
    stderr: '',
  })
  const nonAdminRepo = readAdminPushRepository(baseConfig)
  assert.equal(nonAdminRepo.admin, false)
  assert.equal(mockState.rememberCalls.length, 1)
})

test('readAdminPushRepository reports unreadable and failed GitHub API responses', () => {
  resetMocks()

  // Unreadable with stderr and null status
  assert.throws(
    () =>
      readAdminPushRepository(baseConfig, {
        runGh: () => ({
          status: null,
          stdout: 'garbage',
          stderr: 'bad auth\n',
        }),
      }),
    error =>
      error instanceof AdminPushGithubError &&
      error.status === 1 &&
      /bad auth/.test(error.message),
  )

  // Unreadable without stderr and numeric status
  assert.throws(
    () =>
      readAdminPushRepository(baseConfig, {
        runGh: () => ({ status: 4, stdout: 'garbage', stderr: '' }),
      }),
    error =>
      error instanceof AdminPushGithubError &&
      error.status === 4 &&
      /gh exit 4/.test(error.message),
  )

  // Unreadable via defaultGhRunner with null stdout/stderr/status
  mockState.spawnSyncHandler = () => ({
    status: null,
    stdout: null,
    stderr: null,
  })
  assert.throws(
    () => readAdminPushRepository(baseConfig),
    error =>
      error instanceof AdminPushGithubError &&
      error.status === 1 &&
      /gh exit 1/.test(error.message),
  )

  // Non-zero exit even with HTTP 200
  assert.throws(
    () =>
      readAdminPushRepository(baseConfig, {
        runGh: () => ({
          status: 1,
          stdout: httpResponse(200, makeRepoPayload()),
          stderr: 'cli failed',
        }),
      }),
    error =>
      error instanceof AdminPushGithubError &&
      error.status === 200 &&
      /HTTP 200 — cli failed/.test(error.message),
  )

  // HTTP < 200
  assert.throws(
    () =>
      readAdminPushRepository(baseConfig, {
        runGh: () => ({
          status: 0,
          stdout: httpResponse(100, {}),
          stderr: '',
        }),
      }),
    /HTTP 100/,
  )

  // Retry-after header guidance
  assert.throws(
    () =>
      readAdminPushRepository(baseConfig, {
        runGh: () => ({
          status: 0,
          stdout: httpResponse(429, {}, { 'Retry-After': '30' }),
          stderr: '',
        }),
      }),
    /retry after 30 seconds/,
  )

  // Rate-limit remaining 0 with reset timestamp
  assert.throws(
    () =>
      readAdminPushRepository(baseConfig, {
        runGh: () => ({
          status: 0,
          stdout: httpResponse(
            403,
            {},
            { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': '1700000000' },
          ),
          stderr: '',
        }),
      }),
    /resets at 1700000000/,
  )

  // Rate-limit remaining 0 without reset timestamp
  assert.throws(
    () =>
      readAdminPushRepository(baseConfig, {
        runGh: () => ({
          status: 0,
          stdout: httpResponse(403, {}, { 'X-RateLimit-Remaining': '0' }),
          stderr: '',
        }),
      }),
    /resets at an unspecified time/,
  )
})

test('patchAdminPushProperties handles empty properties, PATCH payloads, and allowEmptySuccess', () => {
  resetMocks()
  assert.equal(patchAdminPushProperties(baseConfig, {}), undefined)

  // Non-empty with runGh returning empty body
  const emptyRes = patchAdminPushProperties(
    baseConfig,
    { tier: 'core', cleared: null },
    {
      runGh: (args, input) => {
        assert.deepEqual(args, [
          'api',
          '--include',
          '--hostname',
          'github.com',
          '-X',
          'PATCH',
          'repos/acme/widget/properties/values',
          '--input',
          '-',
        ])
        assert.equal(
          input,
          JSON.stringify({
            properties: [
              { property_name: 'tier', value: 'core' },
              { property_name: 'cleared', value: null },
            ],
          }),
        )
        return { status: 0, stdout: '', stderr: '' }
      },
    },
  )
  assert.equal(emptyRes?.status, 204)
  assert.equal(emptyRes?.body, '')

  // 204 header-only without blank-line separator
  const headerOnly204 = patchAdminPushProperties(
    baseConfig,
    { tier: 'core' },
    {
      runGh: () => ({
        status: 0,
        stdout: 'HTTP/2 204 No Content\r\nX-Test: 1\r\n',
        stderr: '',
      }),
    },
  )
  assert.equal(headerOnly204?.status, 204)

  // 204 header-only with malformed header line -> rejected as unreadable
  assert.throws(
    () =>
      patchAdminPushProperties(
        baseConfig,
        { tier: 'core' },
        {
          runGh: () => ({
            status: 0,
            stdout: 'HTTP/2 204\nnot-a-header\n',
            stderr: '',
          }),
        },
      ),
    /GitHub API response was unreadable/,
  )

  // 200 without blank-line separator -> rejected as unreadable
  assert.throws(
    () =>
      patchAdminPushProperties(
        baseConfig,
        { tier: 'core' },
        {
          runGh: () => ({
            status: 0,
            stdout: 'HTTP/2 200 OK\n',
            stderr: '',
          }),
        },
      ),
    /GitHub API response was unreadable/,
  )

  // Default runner with input passed through to spawnSync
  mockState.spawnSyncHandler = (_cmd, _args, options) => {
    assert.equal(
      options['input'],
      JSON.stringify({ properties: [{ property_name: 'k', value: 'v' }] }),
    )
    return { status: 0, stdout: '', stderr: '' }
  }
  const defaultRes = patchAdminPushProperties(baseConfig, { k: 'v' })
  assert.equal(defaultRes?.status, 204)
})

test('readAdminPushRepositoryAndRulesetList fetches repo and rulesets concurrently', async () => {
  resetMocks()
  const ruleset = makeManagedRuleset(77)
  const prepared = await readAdminPushRepositoryAndRulesetList(baseConfig, {
    runGh: async args => {
      const endpoint = args[4]
      if (endpoint === 'repos/acme/widget') {
        return {
          status: 0,
          stdout: httpResponse(200, makeRepoPayload()),
          stderr: '',
        }
      }
      return {
        status: 0,
        stdout: httpResponse(200, [
          ruleset,
          {
            name: 'Audit GHA Workflows - add disable-github-actions-security to disable',
            source_type: 'Enterprise',
            target: 'branch',
            enforcement: 'active',
          },
        ]),
        stderr: '',
      }
    },
  })

  assert.equal(prepared.repository.admin, true)
  assert.deepEqual(prepared.repository.enterpriseExemptions, {
    audit: true,
    review: false,
  })
  assert.equal(prepared.rulesetList.status, 200)

  // Rejects when repository fetch rejects
  await assert.rejects(
    () =>
      readAdminPushRepositoryAndRulesetList(baseConfig, {
        runGh: async args => {
          if (args[4] === 'repos/acme/widget') {
            return {
              status: 1,
              stdout: httpResponse(404, {}),
              stderr: 'missing repo',
            }
          }
          return {
            status: 0,
            stdout: httpResponse(200, [ruleset]),
            stderr: '',
          }
        },
      }),
    /missing repo/,
  )

  // Rejects when ruleset list fetch rejects
  await assert.rejects(
    () =>
      readAdminPushRepositoryAndRulesetList(baseConfig, {
        runGh: async args => {
          if (args[4] === 'repos/acme/widget') {
            return {
              status: 0,
              stdout: httpResponse(200, makeRepoPayload()),
              stderr: '',
            }
          }
          return {
            status: 1,
            stdout: httpResponse(500, {}),
            stderr: 'rulesets down',
          }
        },
      }),
    /rulesets down/,
  )
})

test('readAdminPushRepositoryAndRulesetList exercises defaultGhRunnerAsync and credential paths', async () => {
  resetMocks()
  const credential: RepositoryAdminCredential = {
    identity: 'id-async',
    environment: { GH_TOKEN: 'tok', GH_HOST: 'github.com' },
  }
  mockState.credential = credential
  mockState.organizationAccess = {
    admin: true,
    checkedAt: 1,
    enterpriseAdmin: true,
    host: 'github.com',
    login: 'alice',
    organization: 'acme',
    organizationAdmin: false,
  }
  mockState.spawnHandler = async (_cmd, args, options) => {
    assert.equal(options['input'], 'custom-input')
    if (args[4] === 'repos/acme/widget') {
      return {
        code: 0,
        signal: null,
        stdout: httpResponse(
          200,
          makeRepoPayload({ permissions: { admin: false } }),
        ),
        stderr: '',
      }
    }
    return {
      code: 0,
      signal: null,
      stdout: httpResponse(200, [makeManagedRuleset(88)]),
      stderr: '',
    }
  }

  const result = await readAdminPushRepositoryAndRulesetList(baseConfig, {
    input: 'custom-input',
  })
  assert.equal(result.repository.admin, true)
  assert.equal(result.repository.organizationAdmin, false)
  assert.equal(result.repository.enterpriseAdmin, true)
  assert.equal(mockState.rememberCalls.length, 1)

  // Without credential and with spawn resolving null stdout/stderr
  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 0,
    signal: null,
    stdout: null,
    stderr: null,
  })
  await assert.rejects(
    () => readAdminPushRepositoryAndRulesetList(baseConfig),
    error => error instanceof AdminPushGithubError && error.status === 0,
  )

  // spawn rejecting with numeric code and stdout/stderr
  resetMocks()
  mockState.spawnHandler = async () => {
    throw Object.assign(new Error('cmd fail'), {
      code: 9,
      stdout: 'out',
      stderr: 'numeric-err',
    })
  }
  await assert.rejects(
    () => readAdminPushRepositoryAndRulesetList(baseConfig),
    error =>
      error instanceof AdminPushGithubError &&
      error.status === 9 &&
      /numeric-err/.test(error.message),
  )

  // spawn rejecting with plain Error (non-numeric code)
  resetMocks()
  mockState.spawnHandler = async () => {
    throw new Error('plain spawn error')
  }
  await assert.rejects(
    () => readAdminPushRepositoryAndRulesetList(baseConfig),
    error =>
      error instanceof AdminPushGithubError &&
      error.status === 1 &&
      /plain spawn error/.test(error.message),
  )
})

test('verifyAdminPushPullRequestRule delegates with top-level or nested protection options', async () => {
  resetMocks()
  const ruleset = makeManagedRuleset(99)
  const prefetchedList: GhApiResponse = {
    status: 200,
    headers: {},
    body: JSON.stringify([ruleset]),
  }

  await verifyAdminPushPullRequestRule(
    { ...baseConfig, branch: 'main' },
    {
      prefetchedList,
      github: {
        runGh: () => ({
          status: 0,
          stdout: httpResponse(200, ruleset),
          stderr: '',
        }),
      },
    },
  )

  await verifyAdminPushPullRequestRule(
    { ...baseConfig, branch: 'main' },
    {
      protection: {
        prefetchedList,
        github: {
          runGh: () => ({
            status: 0,
            stdout: httpResponse(200, ruleset),
            stderr: '',
          }),
        },
      },
    },
  )

  mockState.spawnHandler = async (_cmd, args) => {
    if (args[4] === 'repos/acme/widget/rulesets') {
      return {
        code: 0,
        signal: null,
        stdout: httpResponse(200, [ruleset]),
        stderr: '',
      }
    }
    return {
      code: 0,
      signal: null,
      stdout: httpResponse(200, ruleset),
      stderr: '',
    }
  }
  await verifyAdminPushPullRequestRule({ ...baseConfig, branch: 'main' })
})
