import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

const MOCK_KEY = Symbol.for('vowen.test.localSettingsMocks')

interface SpawnSyncResult {
  status: number | null
  stdout: string
  stderr?: string | undefined
}

interface LocalSettingsMockState {
  isCI: boolean
  logs: string[]
  ownsRelocatedTests: boolean
  resolveRepoResult: string | undefined
  spawnCalls: Array<{ cmd: string; args: readonly string[] }>
  spawnHandler: (cmd: string, args: readonly string[]) => SpawnSyncResult
}

const mockState: LocalSettingsMockState = {
  isCI: false,
  logs: [],
  ownsRelocatedTests: true,
  resolveRepoResult: 'example-org/vowen',
  spawnCalls: [],
  spawnHandler: () => ({ status: 0, stdout: '{}' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ls-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.localSettingsMocks')]
          export function getScriptLogger() {
            return {
              info: msg => state.logs.push('info:' + msg),
              log: msg => state.logs.push('log:' + msg),
              warn: msg => state.logs.push('warn:' + msg),
              error: msg => state.logs.push('error:' + msg),
              fail: msg => state.logs.push('fail:' + msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:ls-ci') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.localSettingsMocks')]
          export function isCI() {
            return state.isCI
          }
        `,
      }
    }
    if (url === 'mock:ls-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.localSettingsMocks')]
          export function spawnSync(cmd, args) {
            state.spawnCalls.push({ cmd, args })
            return state.spawnHandler(cmd, args)
          }
        `,
      }
    }
    if (url === 'mock:ls-detect') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.localSettingsMocks')]
          export function resolveRepo() {
            return state.resolveRepoResult
          }
        `,
      }
    }
    if (url === 'mock:ls-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.localSettingsMocks')]
          export let OWNS_RELOCATED_TESTS = state.ownsRelocatedTests
          export function __syncPaths() {
            OWNS_RELOCATED_TESTS = state.ownsRelocatedTests
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/checks/local-settings.mts')
    ) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:ls-script-output' }
      }
      if (specifier === '../env/ci.mts') {
        return { shortCircuit: true, url: 'mock:ls-ci' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:ls-child-process' }
      }
      if (specifier === '../lint-github-settings/detect.mts') {
        return { shortCircuit: true, url: 'mock:ls-detect' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:ls-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { __syncPaths } = (await import('mock:ls-paths' as string)) as {
  __syncPaths: () => void
}
const {
  assertLocalSettingsUser,
  assertSettingsCommandResult,
  classifySettingsAccess,
  filterSettingsRepos,
  parseSettingsAccessResponse,
  readSettingsAccess,
  recordUnavailableSettingsRequest,
  requireSettingsValue,
  selectLocalSettingsRepos,
  settingsAuditResult,
} = await import('../../../../.vowen/scripts/checks/local-settings.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks() {
  mockState.isCI = false
  mockState.logs = []
  mockState.ownsRelocatedTests = true
  __syncPaths()
  mockState.resolveRepoResult = 'example-org/vowen'
  mockState.spawnCalls = []
  mockState.spawnHandler = () => ({ status: 0, stdout: '{}' })
}

function httpResponse(
  statusLine: string,
  body: string,
  extraHeaders = '',
): string {
  const headers = extraHeaders
    ? `${statusLine}\r\n${extraHeaders}\r\n\r\n`
    : `${statusLine}\r\n\r\n`
  return `${headers}${body}`
}

test('assertLocalSettingsUser rejects CI sessions and respects options.ci override', () => {
  resetMocks()
  mockState.isCI = true
  assert.throws(
    () =>
      assertLocalSettingsUser({
        probeUser: () => ({ type: 'User', login: 'alice' }),
        quiet: true,
      }),
    /GitHub settings audit refused in CI/,
  )
  assert.throws(
    () =>
      assertLocalSettingsUser({
        ci: true,
        probeUser: () => ({ type: 'User', login: 'alice' }),
        quiet: true,
      }),
    /GitHub settings audit refused in CI/,
  )
  const ok = assertLocalSettingsUser({
    ci: false,
    probeUser: () => ({ type: 'User', login: 'alice' }),
    quiet: true,
  })
  assert.deepEqual(ok, { login: 'alice', role: 'unavailable' })
  assert.deepEqual(mockState.logs, [])
})

test('assertLocalSettingsUser probes gh api user when probeUser is omitted', () => {
  resetMocks()
  mockState.spawnHandler = () => ({ status: 1, stdout: '' })
  assert.throws(
    () => assertLocalSettingsUser({ quiet: true }),
    /GitHub settings account verification failed/,
  )
  assert.deepEqual(mockState.spawnCalls, [{ cmd: 'gh', args: ['api', 'user'] }])

  mockState.spawnHandler = () => ({ status: 0, stdout: '{bad json' })
  assert.throws(
    () => assertLocalSettingsUser({ quiet: true }),
    /GitHub settings account verification failed/,
  )

  mockState.spawnHandler = () => ({
    status: 0,
    stdout: JSON.stringify({ type: 'User', login: 'alice' }),
  })
  assert.deepEqual(assertLocalSettingsUser({ quiet: true }), {
    login: 'alice',
    role: 'unavailable',
  })
})

test('assertLocalSettingsUser rejects non-object, non-User, empty login, and bot accounts', () => {
  resetMocks()
  for (const invalid of [
    null,
    'alice',
    { type: 'Bot', login: 'bot' },
    { type: 'User', login: 123 },
    { type: 'User', login: '' },
    { type: 'User', login: 'dependabot[bot]' },
  ]) {
    assert.throws(
      () => assertLocalSettingsUser({ probeUser: () => invalid, quiet: true }),
      /GitHub settings account verification failed/,
    )
  }
})

test('assertLocalSettingsUser resolves roles and respects argv --quiet when quiet option is omitted', () => {
  resetMocks()
  const origArgv = process.argv
  try {
    process.argv = ['node', 'script.mts', '--quiet']
    assert.deepEqual(
      assertLocalSettingsUser({
        probeUser: () => ({ type: 'User', login: 'alice' }),
      }),
      { login: 'alice', role: 'unavailable' },
    )
    assert.deepEqual(mockState.logs, [])

    process.argv = ['node', 'script.mts']

    // No origin remote -> role 'unavailable'
    mockState.resolveRepoResult = undefined
    assert.deepEqual(
      assertLocalSettingsUser({
        probeUser: () => ({ type: 'User', login: 'alice' }),
      }),
      { login: 'alice', role: 'unavailable' },
    )
    assert.equal(
      mockState.logs.at(-1),
      'log:Executing sweep as alice using unavailable permissions.',
    )

    // Admin, write, read, and none permissions
    mockState.resolveRepoResult = 'example-org/vowen'
    for (const [permissions, expectedRole] of [
      [{ admin: true, push: true, pull: true }, 'admin'],
      [{ admin: false, push: true, pull: true }, 'write'],
      [{ admin: false, push: false, pull: true }, 'read'],
      [{ admin: false, push: false, pull: false }, 'unavailable'],
    ] as const) {
      mockState.spawnHandler = () => ({
        status: 0,
        stdout: httpResponse('HTTP/2 200', JSON.stringify({ permissions })),
      })
      assert.deepEqual(
        assertLocalSettingsUser({
          probeUser: () => ({ type: 'User', login: 'alice' }),
          quiet: false,
        }),
        { login: 'alice', role: expectedRole },
      )
    }

    // Unavailable (404 / 403) without permissions returns 'unavailable'
    mockState.spawnHandler = () => ({
      status: 1,
      stdout: httpResponse(
        'HTTP/1.1 404 Not Found',
        JSON.stringify({ message: 'Not Found' }),
      ),
    })
    assert.deepEqual(
      assertLocalSettingsUser({
        probeUser: () => ({ type: 'User', login: 'alice' }),
        quiet: false,
      }),
      { login: 'alice', role: 'unavailable' },
    )

    // Unavailable with non-object body
    mockState.spawnHandler = () => ({
      status: 1,
      stdout: httpResponse('HTTP/1.1 404 Not Found', 'null'),
    })
    assert.deepEqual(
      assertLocalSettingsUser({
        probeUser: () => ({ type: 'User', login: 'alice' }),
        quiet: false,
      }),
      { login: 'alice', role: 'unavailable' },
    )

    // 500 error throws role lookup error
    mockState.spawnHandler = () => ({
      status: 1,
      stdout: httpResponse('HTTP/1.1 500 Internal Server Error', '{}'),
    })
    assert.throws(
      () =>
        assertLocalSettingsUser({
          probeUser: () => ({ type: 'User', login: 'alice' }),
          quiet: false,
        }),
      /GitHub repository role lookup failed/,
    )

    // 200 without permissions object throws invalid schema error
    mockState.spawnHandler = () => ({
      status: 0,
      stdout: httpResponse('HTTP/1.1 200 OK', JSON.stringify({ id: 1 })),
    })
    assert.throws(
      () =>
        assertLocalSettingsUser({
          probeUser: () => ({ type: 'User', login: 'alice' }),
          quiet: false,
        }),
      /GitHub settings response is invalid/,
    )
  } finally {
    process.argv = origArgv
  }
})

test('selectLocalSettingsRepos handles vowen and member checkouts', () => {
  resetMocks()
  const repos = [
    { owner: 'example-org', name: 'vowen' },
    { owner: 'example-org', name: 'acorn' },
  ]

  // Vowen checkout via OWNS_RELOCATED_TESTS=true (default) selects any repo
  assert.deepEqual(selectLocalSettingsRepos(repos, ['acorn']), {
    selected: [{ owner: 'example-org', name: 'acorn' }],
    unmatched: [],
  })

  // Member checkout via options.vowen=false and resolveRepo fallback
  mockState.resolveRepoResult = 'example-org/acorn'
  assert.deepEqual(
    selectLocalSettingsRepos(repos, ['acorn'], { vowen: false }),
    {
      selected: [{ owner: 'example-org', name: 'acorn' }],
      unmatched: [],
    },
  )

  // Member checkout selecting another repo is refused
  assert.throws(
    () => selectLocalSettingsRepos(repos, ['vowen'], { vowen: false }),
    /GitHub settings repository selection refused/,
  )

  // Member checkout with missing or unregistered origin fails
  assert.throws(
    () =>
      selectLocalSettingsRepos(repos, [], {
        vowen: false,
        origin: undefined,
      }),
    /GitHub settings repository selection failed/,
  )
  assert.throws(
    () =>
      selectLocalSettingsRepos(repos, [], {
        vowen: false,
        origin: 'example-org/unknown',
      }),
    /GitHub settings repository selection failed/,
  )
})

test('classifySettingsAccess classifies 2xx, 404, 403 variants, and errors', () => {
  assert.equal(classifySettingsAccess({ status: 200 }), 'available')
  assert.equal(classifySettingsAccess({ status: 299 }), 'available')
  assert.equal(classifySettingsAccess({ status: 404 }), 'unavailable')
  assert.equal(classifySettingsAccess({ status: 500 }), 'error')
  assert.equal(classifySettingsAccess({ status: undefined }), 'error')

  for (const msg of [
    'Resource not accessible by integration',
    'Resource not accessible by personal access token',
    'Must have admin rights to Repository.',
    'You must have administrative rights.',
  ]) {
    assert.equal(
      classifySettingsAccess({ status: 403, message: msg, rateRemaining: 100 }),
      'unavailable',
    )
  }

  assert.equal(
    classifySettingsAccess({
      status: 403,
      message: 'Resource not accessible by integration',
      rateRemaining: 0,
    }),
    'error',
  )
  assert.equal(
    classifySettingsAccess({
      status: 403,
      message: 'API rate limit exceeded; must have admin rights',
      rateRemaining: 50,
    }),
    'error',
  )
  assert.equal(
    classifySettingsAccess({
      status: 403,
      message: 'Abuse detection mechanism triggered',
      rateRemaining: 50,
    }),
    'error',
  )
  assert.equal(classifySettingsAccess({ status: 403 }), 'error')
})

test('parseSettingsAccessResponse and readSettingsAccess parse headers, body, and validate 2xx objects', () => {
  resetMocks()
  mockState.spawnHandler = () => ({
    status: 0,
    stdout:
      'HTTP/1.1 200 OK\nX-RateLimit-Remaining: 42\n\n{"permissions":{"admin":true}}',
  })
  const parsed = readSettingsAccess('repos/example-org/vowen')
  assert.deepEqual(mockState.spawnCalls, [
    { cmd: 'gh', args: ['api', '--include', 'repos/example-org/vowen'] },
  ])
  assert.deepEqual(parsed, {
    status: 200,
    body: { permissions: { admin: true } },
    message: undefined,
    rateRemaining: 42,
  })

  const errorResp = parseSettingsAccessResponse(
    httpResponse('HTTP/2 403', JSON.stringify({ message: 'Forbidden' })),
    { status: 1 },
  )
  assert.deepEqual(errorResp, {
    status: 403,
    body: { message: 'Forbidden' },
    message: 'Forbidden',
    rateRemaining: undefined,
  })

  const noHeaderInvalidJson = parseSettingsAccessResponse('not-http-or-json', {
    status: 1,
  })
  assert.deepEqual(noHeaderInvalidJson, {
    status: undefined,
    body: undefined,
    message: undefined,
    rateRemaining: undefined,
  })

  // 2xx validation failures
  assert.throws(
    () =>
      parseSettingsAccessResponse(httpResponse('HTTP/1.1 200 OK', '{}'), {
        status: 1,
      }),
    /GitHub repository metadata is invalid/,
  )
  assert.throws(
    () =>
      parseSettingsAccessResponse(httpResponse('HTTP/1.1 200 OK', '[]'), {
        status: 0,
      }),
    /GitHub repository metadata is invalid/,
  )
  assert.throws(
    () =>
      parseSettingsAccessResponse(httpResponse('HTTP/1.1 200 OK', 'bad-json'), {
        status: 0,
      }),
    /GitHub repository metadata is invalid/,
  )
})

test('filterSettingsRepos partitions selected/skipped repos and enforces permissions/errors', () => {
  resetMocks()
  const repos = [
    { owner: 'example-org', name: 'admin-repo' },
    { owner: 'example-org', name: 'pull-repo' },
    { owner: 'example-org', name: 'no-perm-repo' },
    { owner: 'example-org', name: 'missing-repo' },
  ]

  const responses: Record<string, { status: number; body: unknown }> = {
    'admin-repo': { status: 200, body: { permissions: { admin: true } } },
    'pull-repo': {
      status: 200,
      body: { permissions: { admin: false, pull: true } },
    },
    'no-perm-repo': {
      status: 200,
      body: { permissions: { admin: false, pull: false } },
    },
    'missing-repo': { status: 404, body: undefined },
  }

  const normal = filterSettingsRepos(repos, {
    probe: repo => responses[repo.name]!,
  })
  assert.deepEqual(normal.selected, [repos[0], repos[1]])
  assert.deepEqual(normal.skipped, [repos[2], repos[3]])

  // requireAdmin skips pull-only repos
  const adminOnly = filterSettingsRepos(repos, {
    probe: repo => responses[repo.name]!,
    requireAdmin: true,
  })
  assert.deepEqual(adminOnly.selected, [repos[0]])
  assert.deepEqual(adminOnly.skipped, [repos[1], repos[2], repos[3]])

  // Default readSettingsAccess path when probe is omitted
  mockState.spawnHandler = () => ({
    status: 0,
    stdout: httpResponse(
      'HTTP/1.1 200 OK',
      JSON.stringify({ permissions: { admin: true } }),
    ),
  })
  const defaultRead = filterSettingsRepos([repos[0]!])
  assert.deepEqual(defaultRead, { selected: [repos[0]], skipped: [] })

  // Error response throws with status or 'unknown'
  assert.throws(
    () =>
      filterSettingsRepos([repos[0]!], {
        probe: () => ({ status: undefined }),
      }),
    /Saw HTTP unknown/,
  )
  assert.throws(
    () =>
      filterSettingsRepos([repos[0]!], {
        probe: () => ({ status: 502 }),
      }),
    /Saw HTTP 502/,
  )

  // Available 2xx without permissions object throws
  assert.throws(
    () =>
      filterSettingsRepos([repos[0]!], {
        probe: () => ({ status: 200, body: {} }),
      }),
    /GitHub settings response is invalid/,
  )
})

test('assertSettingsCommandResult handles success, unavailable, and failures', () => {
  resetMocks()
  assert.equal(assertSettingsCommandResult({ status: 0 }), 'available')

  assert.equal(
    assertSettingsCommandResult({
      status: 1,
      stderr: Buffer.from('gh: Not Found (HTTP 404)\n'),
    }),
    'unavailable',
  )
  assert.equal(
    assertSettingsCommandResult({
      status: 1,
      stderr: 'gh: Resource not accessible by integration (HTTP 403)',
    }),
    'unavailable',
  )

  assert.throws(
    () =>
      assertSettingsCommandResult({
        status: 1,
        stderr: 'gh: Bad Gateway (HTTP 502)',
      }),
    /Saw HTTP 502/,
  )
  assert.throws(
    () => assertSettingsCommandResult({ status: 1 }),
    /Saw HTTP unknown/,
  )
})

test('settingsAuditResult aggregates checked, skipped, unavailable, and exitCode states', () => {
  resetMocks()
  const origExitCode = process.exitCode
  try {
    process.exitCode = undefined

    // 1. Fresh state -> unknown
    assertLocalSettingsUser({
      probeUser: () => ({ type: 'User', login: 'alice' }),
      quiet: true,
    })
    assert.deepEqual(settingsAuditResult(), {
      exitCode: 0,
      data: { checked: 0, skipped: 0, unknown: 1, status: 'unknown' },
    })

    // 2. Only skipped -> skipped
    filterSettingsRepos([{ owner: 'example-org', name: 'r1' }], {
      probe: () => ({ status: 404 }),
    })
    assert.deepEqual(settingsAuditResult(), {
      exitCode: 0,
      data: { checked: 0, skipped: 1, unknown: 0, status: 'skipped' },
    })

    // 3. Checked and skipped -> partial
    filterSettingsRepos([{ owner: 'example-org', name: 'r2' }], {
      probe: () => ({ status: 200, body: { permissions: { admin: true } } }),
    })
    assert.deepEqual(settingsAuditResult(), {
      exitCode: 0,
      data: { checked: 1, skipped: 1, unknown: 0, status: 'partial' },
    })

    // 4. Unavailable request collapses checked into skipped -> skipped
    recordUnavailableSettingsRequest()
    assert.deepEqual(settingsAuditResult(), {
      exitCode: 0,
      data: { checked: 0, skipped: 2, unknown: 0, status: 'skipped' },
    })

    // 5. Only checked -> pass
    assertLocalSettingsUser({
      probeUser: () => ({ type: 'User', login: 'alice' }),
      quiet: true,
    })
    filterSettingsRepos([{ owner: 'example-org', name: 'r1' }], {
      probe: () => ({ status: 200, body: { permissions: { admin: true } } }),
    })
    assert.deepEqual(settingsAuditResult(), {
      exitCode: 0,
      data: { checked: 1, skipped: 0, unknown: 0, status: 'pass' },
    })

    // 6. Non-zero process.exitCode -> drift
    process.exitCode = 1
    assert.deepEqual(settingsAuditResult(), {
      exitCode: 1,
      data: { checked: 1, skipped: 0, unknown: 0, status: 'drift' },
    })
  } finally {
    process.exitCode = origExitCode
  }
})

test('requireSettingsValue returns defined values and throws on undefined', () => {
  assert.equal(requireSettingsValue(0), 0)
  assert.equal(requireSettingsValue(false), false)
  assert.equal(requireSettingsValue(null), null)
  assert.throws(
    () => requireSettingsValue(undefined),
    /GitHub settings response is invalid/,
  )
})
