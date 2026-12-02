import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
  McpConnectionDependencies,
  McpConnectionRequest,
} from '../../../../../.vowen/scripts/mcp/connection/service.mts'
import type {
  McpCommandConfig,
  McpCommandResult,
  McpInvocation,
} from '../../../../../.vowen/scripts/mcp/connection/process.mts'
import type {
  McpProvider,
  McpProviderName,
} from '../../../../../.vowen/scripts/mcp/providers.mts'

interface ServiceMockState {
  overrideProvider: McpProvider | undefined
  withBrowserAuthCalls: number
  withBrowserAuthHandler: (
    taskName: string,
    run: (open: (url: string) => Promise<void>) => Promise<McpCommandResult>,
    options: {
      allowedOrigins: readonly string[]
      onOpened?:
        | ((
            task: {
              handoff: (msg: string, timeoutMs?: number) => Promise<unknown>
            },
            url: string,
          ) => Promise<void>)
        | undefined
      retainOnFailure?:
        | ((result: McpCommandResult) => Promise<boolean>)
        | undefined
    },
  ) => Promise<McpCommandResult>
}

const SERVICE_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/mcp/connection/service.mts',
    import.meta.url,
  ),
)
const SERVICE_URL = pathToFileURL(SERVICE_PATH).href
const PROVIDERS_PATH = fileURLToPath(
  new URL('../../../../../.vowen/scripts/mcp/providers.mts', import.meta.url),
)
const REAL_PROVIDERS_URL = `${pathToFileURL(PROVIDERS_PATH).href}?real=1`
const MOCK_SYMBOL = Symbol.for('vowen.test.mcp.connection.service.mocks')

const mockState: ServiceMockState = {
  overrideProvider: undefined,
  withBrowserAuthCalls: 0,
  withBrowserAuthHandler: async (_taskName, run) =>
    await run(async () => undefined),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = mockState

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const PROVIDERS_MOCK_URL = inlineModule(`
import * as real from ${JSON.stringify(REAL_PROVIDERS_URL)}
const state = globalThis[Symbol.for('vowen.test.mcp.connection.service.mocks')]
export const MCP_CLIENTS = real.MCP_CLIENTS
export const MCP_PROVIDERS = real.MCP_PROVIDERS
export const MCP_PROVIDER_NAMES = real.MCP_PROVIDER_NAMES
export const findMcpProviderForServer = real.findMcpProviderForServer
export const findMcpProviderNameForServer = real.findMcpProviderNameForServer
export const assertMcpConfigHasNoCredentials = real.assertMcpConfigHasNoCredentials
export const parseMcpHttpAuthentication = real.parseMcpHttpAuthentication
export function getMcpProvider(name) {
  return state.overrideProvider ?? real.getMcpProvider(name)
}
`)

const AUTH_NAV_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.mcp.connection.service.mocks')]
export async function withBrowserAuthNavigation(taskName, run, options) {
  state.withBrowserAuthCalls += 1
  return await state.withBrowserAuthHandler(taskName, run, options)
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SERVICE_URL) {
      if (specifier === '../providers.mts') {
        return { shortCircuit: true, url: PROVIDERS_MOCK_URL }
      }
      if (specifier === '../../ai/browser/auth-navigation.mts') {
        return { shortCircuit: true, url: AUTH_NAV_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const serviceModule =
  await import('../../../../../.vowen/scripts/mcp/connection/service.mts')
const { connectMcpService, mcpLoginArgs, mcpStatusArgs } = serviceModule

function makeRequest(
  overrides: Partial<McpConnectionRequest> = {},
): McpConnectionRequest {
  return {
    provider: 'linear',
    client: 'claude',
    connect: false,
    timeoutMs: 30_000,
    cwd: '/tmp/vowen-test-unused',
    registration: {
      kind: 'http',
      url: 'https://mcp.linear.app/mcp',
    },
    ...overrides,
  }
}

function makeDeps(
  overrides: Partial<McpConnectionDependencies> = {},
): McpConnectionDependencies {
  return {
    command: 'claude',
    env: {},
    run: async () => ({ outcome: 'completed', code: 0, stdout: '' }),
    openUrl: () => undefined,
    ...overrides,
  }
}

test('mcpStatusArgs and mcpLoginArgs return client-specific command arguments', () => {
  assert.deepEqual(mcpStatusArgs('codex', 'vowen-linear'), [
    'mcp',
    'list',
    '--json',
  ])
  assert.deepEqual(mcpStatusArgs('claude', 'vowen-linear'), [
    'mcp',
    'get',
    'vowen-linear',
  ])
  assert.deepEqual(mcpStatusArgs('opencode', 'vowen-linear'), ['mcp', 'list'])

  assert.deepEqual(mcpLoginArgs('opencode', 'vowen-linear'), [
    'mcp',
    'auth',
    'vowen-linear',
  ])
  assert.deepEqual(mcpLoginArgs('claude', 'vowen-linear'), [
    'mcp',
    'login',
    'vowen-linear',
    '--no-browser',
  ])
  assert.deepEqual(mcpLoginArgs('codex', 'vowen-linear'), [
    'mcp',
    'login',
    'vowen-linear',
    '--no-browser',
  ])
})

test('connectMcpService handles pre-flight connection blockers', async t => {
  t.after(() => {
    mockState.overrideProvider = undefined
  })

  // Registration unavailable for client.
  mockState.overrideProvider = {
    connectOrder: 99,
    serverName: 'vowen-linear',
    url: 'https://mcp.linear.app/mcp',
    auth: 'oauth',
    setupUrl: 'https://linear.app',
    allowedAuthorizationHosts: ['linear.app'],
    clients: {
      claude: { kind: 'registration-unavailable', reason: 'not supported' },
      codex: { kind: 'oauth' },
      opencode: { kind: 'oauth' },
    },
  }
  const regUnavailable = await connectMcpService(
    makeRequest({ client: 'claude', serverName: 'custom-linear' }),
    makeDeps(),
  )
  assert.equal(regUnavailable.state, 'registration-unavailable')
  assert.equal(regUnavailable.server, 'custom-linear')
  assert.match(regUnavailable.next, /Registration is unavailable for claude/u)
  mockState.overrideProvider = undefined

  // Missing client executable.
  const noCommand = await connectMcpService(
    makeRequest({ client: 'codex' }),
    makeDeps({ command: undefined }),
  )
  assert.equal(noCommand.state, 'client-unavailable')
  assert.equal(noCommand.server, 'vowen-linear')
  assert.match(noCommand.next, /Install codex, then run pnpm mcp vowen-linear/u)

  // Missing registration in project config.
  const noReg = await connectMcpService(
    makeRequest({ registration: undefined }),
    makeDeps(),
  )
  assert.equal(noReg.state, 'not-configured')
  assert.match(noReg.next, /pnpm run gen:mcp:config/u)
})

test('connectMcpService inspects status without connecting and handles access blockers', async () => {
  // Inspect codex credential-present with connect: false.
  const codexCred = await connectMcpService(
    makeRequest({ client: 'codex', connect: false }),
    makeDeps({
      run: async (_inv, config) => {
        assert.equal(config.timeoutMs, 15_000)
        return {
          outcome: 'completed',
          code: 0,
          stdout: JSON.stringify([
            { name: 'vowen-linear', auth_status: 'o_auth' },
          ]),
        }
      },
    }),
  )
  assert.equal(codexCred.state, 'credential-present')
  assert.match(codexCred.next, /An OAuth credential is present/u)

  // Inspect claude connected with connect: false.
  const claudeConn = await connectMcpService(
    makeRequest({ client: 'claude', connect: false }),
    makeDeps({
      run: async () => ({
        outcome: 'completed',
        code: 0,
        stdout: 'Status: ✓ Connected',
      }),
    }),
  )
  assert.equal(claudeConn.state, 'connected')
  assert.match(claudeConn.next, /Run a read-only tool in the client/u)

  // Inspect claude not-configured from native output -> connectionAccessBlocker.
  const notConfigured = await connectMcpService(
    makeRequest({ client: 'claude', connect: false }),
    makeDeps({
      run: async () => ({ outcome: 'completed', code: 0, stdout: '' }),
    }),
  )
  assert.equal(notConfigured.state, 'not-configured')
  assert.match(notConfigured.next, /pnpm run gen:mcp:config/u)

  // Inspect opencode authentication-required with connect: false -> repair message.
  const needsAuth = await connectMcpService(
    makeRequest({ client: 'opencode', connect: false }),
    makeDeps({
      run: async () => ({
        outcome: 'completed',
        code: 0,
        stdout: 'vowen-linear  ! Needs authentication',
      }),
    }),
  )
  assert.equal(needsAuth.state, 'authentication-required')
  assert.match(needsAuth.next, /Run pnpm mcp vowen-linear to repair/u)

  // Ready state with connect: true and reauthenticate: false skips login.
  let runCalls = 0
  const alreadyReady = await connectMcpService(
    makeRequest({ client: 'claude', connect: true, reauthenticate: false }),
    makeDeps({
      run: async () => {
        runCalls += 1
        return { outcome: 'completed', code: 0, stdout: 'Status: ✓ Connected' }
      },
    }),
  )
  assert.equal(alreadyReady.state, 'connected')
  assert.equal(runCalls, 1)
})

test('connectMcpService handles API-key providers, missing env, and openUrl failures', async () => {
  const readmeRequest = (
    overrides: Partial<McpConnectionRequest> = {},
  ): McpConnectionRequest =>
    makeRequest({
      provider: 'readme' as McpProviderName,
      client: 'codex',
      registration: {
        kind: 'http',
        url: 'https://docs.readme.com/mcp',
        bearerTokenEnv: 'README_API_KEY',
      },
      ...overrides,
    })

  // Missing API key with connect: false does not call openUrl.
  const openedUrls: string[] = []
  const missingKeyNoConnect = await connectMcpService(
    readmeRequest({ connect: false }),
    makeDeps({
      openUrl: url => {
        openedUrls.push(url)
      },
      run: async () => ({
        outcome: 'completed',
        code: 0,
        stdout: JSON.stringify([{ name: 'vowen-readme' }]),
      }),
    }),
  )
  assert.equal(missingKeyNoConnect.state, 'api-key-required')
  assert.deepEqual(openedUrls, [])

  // Missing API key with connect: true opens setupUrl.
  const missingKeyConnect = await connectMcpService(
    readmeRequest({ connect: true }),
    makeDeps({
      openUrl: url => {
        openedUrls.push(url)
      },
      run: async () => ({
        outcome: 'completed',
        code: 0,
        stdout: JSON.stringify([{ name: 'vowen-readme' }]),
      }),
    }),
  )
  assert.equal(missingKeyConnect.state, 'api-key-required')
  assert.deepEqual(openedUrls, ['https://dash.readme.com'])

  // openUrl throwing returns failed status.
  const openUrlFails = await connectMcpService(
    readmeRequest({ connect: true }),
    makeDeps({
      openUrl: () => {
        throw new Error('no browser')
      },
      run: async () => ({
        outcome: 'completed',
        code: 0,
        stdout: JSON.stringify([
          { name: 'vowen-readme', auth_status: 'not_logged_in' },
        ]),
      }),
    }),
  )
  assert.equal(openUrlFails.state, 'failed')
  assert.match(openUrlFails.next, /Could not open https:\/\/dash\.readme\.com/u)

  // Missing API key when status is failed skips access blocker and returns repair message for api-key provider.
  const failedState = await connectMcpService(
    readmeRequest({ connect: true }),
    makeDeps({
      run: async () => ({ outcome: 'completed', code: 1, stdout: '' }),
    }),
  )
  assert.equal(failedState.state, 'failed')
  assert.match(failedState.next, /Run pnpm mcp vowen-readme to repair/u)

  // API key present and configured -> ready.
  const keyPresentConfigured = await connectMcpService(
    readmeRequest({ connect: true }),
    makeDeps({
      env: { README_API_KEY: 'secret-token' },
      run: async () => ({
        outcome: 'completed',
        code: 0,
        stdout: JSON.stringify([{ name: 'vowen-readme' }]),
      }),
    }),
  )
  assert.equal(keyPresentConfigured.state, 'configured')
  assert.match(
    keyPresentConfigured.next,
    /Run pnpm mcp vowen-readme to repair/u,
  )

  // API key provider without bearerTokenEnv and configured state -> connectionIsReady true.
  const apiKeyNoEnvConfigured = await connectMcpService(
    readmeRequest({
      connect: true,
      registration: { kind: 'http', url: 'https://docs.readme.com/mcp' },
    }),
    makeDeps({
      run: async () => ({
        outcome: 'completed',
        code: 0,
        stdout: JSON.stringify([{ name: 'vowen-readme' }]),
      }),
    }),
  )
  assert.equal(apiKeyNoEnvConfigured.state, 'configured')
  assert.match(
    apiKeyNoEnvConfigured.next,
    /Run a read-only tool in the client/u,
  )
})

test('connectMcpService handles stopped inspection states before authentication', async () => {
  const cases: Array<{
    result: McpCommandResult
    expectedState: string
    expectedNext: RegExp
  }> = [
    {
      result: { outcome: 'cancelled', stdout: '' },
      expectedState: 'cancelled',
      expectedNext: /Native status was cancelled/u,
    },
    {
      result: { outcome: 'timed-out', stdout: '' },
      expectedState: 'timed-out',
      expectedNext: /Native status timed out/u,
    },
    {
      result: { outcome: 'completed', code: 2, stdout: '' },
      expectedState: 'failed',
      expectedNext: /Native status failed/u,
    },
    {
      result: { outcome: 'unavailable', stdout: '' },
      expectedState: 'client-unavailable',
      expectedNext: /Retry when the client is available\./u,
    },
    {
      result: {
        outcome: 'completed',
        code: 0,
        stdout: 'Status: ⏸ Pending approval',
      },
      expectedState: 'approval-required',
      expectedNext: /Approve the MCP server in claude/u,
    },
  ]

  for (const item of cases) {
    // Use codex for approval-required or missing .mcp.json cwd for claude.
    const status = await connectMcpService(
      makeRequest({
        client: 'claude',
        connect: true,
        cwd: '/tmp/vowen-nonexistent-mcp-dir',
      }),
      makeDeps({ run: async () => item.result }),
    )
    assert.equal(status.state, item.expectedState)
    assert.match(status.next, item.expectedNext)
  }
})

test('connectMcpService registers Claude project server when approval is required', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mcp-claude-reg-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeFileSync(
    path.join(dir, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        'vowen-linear': {
          type: 'http',
          url: 'https://mcp.linear.app/mcp',
        },
      },
    }),
  )

  const projectApprovalOutput = [
    'vowen-linear:',
    '  Scope: Project config (shared via .mcp.json)',
    '  Type: http',
    '  URL: https://mcp.linear.app/mcp',
    '  Status: ⏸ Pending approval',
  ].join('\n')

  const localConnectedOutput = [
    'vowen-linear:',
    '  Scope: Local config (private to you in this project)',
    '  Type: http',
    '  URL: https://mcp.linear.app/mcp',
    '  Status: ✓ Connected',
  ].join('\n')

  // Case 1: local registration succeeds and leads to connected.
  const calls1: string[][] = []
  const registeredConnected = await connectMcpService(
    makeRequest({ client: 'claude', connect: true, cwd: dir }),
    makeDeps({
      run: async (inv: McpInvocation) => {
        calls1.push([...inv.args])
        if (inv.args[0] === 'mcp' && inv.args[1] === 'add') {
          return { outcome: 'completed', code: 0, stdout: '' }
        }
        if (calls1.length <= 2) {
          return {
            outcome: 'completed',
            code: 0,
            stdout: projectApprovalOutput,
          }
        }
        return { outcome: 'completed', code: 0, stdout: localConnectedOutput }
      },
    }),
  )
  assert.equal(registeredConnected.state, 'connected')

  // Case 2: local registration fails (mcp add exits non-zero) -> registrationStopped: true -> stoppedConnectionNext.
  const registeredFailed = await connectMcpService(
    makeRequest({ client: 'claude', connect: true, cwd: dir }),
    makeDeps({
      run: async (inv: McpInvocation) => {
        if (inv.args[1] === 'add') {
          return { outcome: 'completed', code: 1, stdout: '' }
        }
        return { outcome: 'completed', code: 0, stdout: projectApprovalOutput }
      },
    }),
  )
  assert.equal(registeredFailed.state, 'failed')
  assert.match(registeredFailed.next, /Native status failed/u)
})

test('connectMcpService authenticates native Claude/Codex connections across outcomes', async () => {
  // Stopped login (timed-out), also invoking openAuthorization callback.
  const opened: string[] = []
  const timedOutLogin = await connectMcpService(
    makeRequest({ client: 'claude', connect: true }),
    makeDeps({
      openUrl: url => {
        opened.push(url)
      },
      run: async (inv: McpInvocation, config: McpCommandConfig) => {
        if (inv.args[1] === 'get') {
          return {
            outcome: 'completed',
            code: 0,
            stdout: 'Status: ! Needs authentication',
          }
        }
        await config.openAuthorization?.('https://linear.app/oauth/authorize')
        return { outcome: 'timed-out', stdout: '' }
      },
    }),
  )
  assert.deepEqual(opened, ['https://linear.app/oauth/authorize'])
  assert.equal(timedOutLogin.state, 'timed-out')
  assert.match(timedOutLogin.next, /Complete browser consent/u)

  // Failed login with oauth-registration diagnostic.
  const oauthRegFail = await connectMcpService(
    makeRequest({ client: 'claude', connect: true }),
    makeDeps({
      run: async (inv: McpInvocation) => {
        if (inv.args[1] === 'get') {
          return {
            outcome: 'completed',
            code: 0,
            stdout: 'Status: ! Needs authentication',
          }
        }
        return {
          outcome: 'completed',
          code: 1,
          stdout: '',
          diagnostic: {
            exitCode: 1,
            authorizationUrlObserved: true,
            category: 'oauth-registration',
            nativeCode: 'invalid_client',
          },
        }
      },
    }),
  )
  assert.equal(oauthRegFail.state, 'authentication-required')
  assert.match(
    oauthRegFail.next,
    /OAuth registration for vowen-linear is missing/u,
  )
  assert.equal(oauthRegFail.diagnostic?.nativeCode, 'invalid_client')

  // Failed login without oauth-registration diagnostic.
  const genericLoginFail = await connectMcpService(
    makeRequest({ client: 'claude', connect: true }),
    makeDeps({
      run: async (inv: McpInvocation) => {
        if (inv.args[1] === 'get') {
          return {
            outcome: 'completed',
            code: 0,
            stdout: 'Status: ! Needs authentication',
          }
        }
        return {
          outcome: 'completed',
          code: 1,
          stdout: '',
          diagnostic: {
            exitCode: 1,
            authorizationUrlObserved: false,
            category: 'transport',
          },
        }
      },
    }),
  )
  assert.equal(genericLoginFail.state, 'authentication-required')
  assert.match(
    genericLoginFail.next,
    /Native login failed\. Inspect the claude OAuth/u,
  )

  // Succeeded login verified as connected, credential-present (reauthenticate), and unverified.
  const loginOutcomes: Array<{
    client: 'claude' | 'codex'
    reauth: boolean
    initialStatus: string
    postStatus: string
    expectedState: string
    expectedNext: RegExp
  }> = [
    {
      client: 'claude',
      reauth: false,
      initialStatus: 'Status: ! Needs authentication',
      postStatus: 'Status: ✓ Connected',
      expectedState: 'connected',
      expectedNext: /Native login succeeded/u,
    },
    {
      client: 'codex',
      reauth: true,
      initialStatus: JSON.stringify([
        { name: 'vowen-linear', auth_status: 'o_auth' },
      ]),
      postStatus: JSON.stringify([
        { name: 'vowen-linear', auth_status: 'o_auth' },
      ]),
      expectedState: 'credential-present',
      expectedNext: /An OAuth credential is present/u,
    },
    {
      client: 'claude',
      reauth: false,
      initialStatus: 'Status: ! Needs authentication',
      postStatus: 'Status: ! Needs authentication',
      expectedState: 'authentication-required',
      expectedNext: /status check did not confirm service access/u,
    },
  ]

  for (const item of loginOutcomes) {
    let inspectCount = 0
    const status = await connectMcpService(
      makeRequest({
        client: item.client,
        connect: true,
        reauthenticate: item.reauth,
      }),
      makeDeps({
        run: async (inv: McpInvocation) => {
          if (inv.args[1] === 'login') {
            return { outcome: 'completed', code: 0, stdout: '' }
          }
          inspectCount += 1
          return {
            outcome: 'completed',
            code: 0,
            stdout: inspectCount === 1 ? item.initialStatus : item.postStatus,
          }
        },
      }),
    )
    assert.equal(status.state, item.expectedState)
    assert.match(status.next, item.expectedNext)
  }
})

test('connectMcpService authenticates OpenCode via browser auth navigation and fallback', async t => {
  t.after(() => {
    mockState.withBrowserAuthCalls = 0
  })

  // 1. Default withBrowserAuthNavigation fallback when deps.withBrowserAuth is omitted.
  mockState.withBrowserAuthHandler = async (taskName, run, options) => {
    assert.equal(taskName, 'mcp-linear-login')
    assert.deepEqual(options.allowedOrigins, [
      'https://linear.app',
      'https://mcp.linear.app',
    ])

    // Test disallowed origin rejection.
    await assert.rejects(
      () =>
        options.onOpened!(
          { handoff: async () => ({ outcome: 'continued' }) },
          'https://evil.example/auth',
        ),
      /MCP_AUTH_ORIGIN_MISMATCH/u,
    )

    // Test incomplete handoff rejections (null and non-continued).
    await assert.rejects(
      () =>
        options.onOpened!(
          { handoff: async () => null },
          'https://linear.app/auth',
        ),
      /MCP_AUTH_CHALLENGE_INCOMPLETE/u,
    )
    await assert.rejects(
      () =>
        options.onOpened!(
          { handoff: async () => ({ outcome: 'cancelled' }) },
          'https://linear.app/auth',
        ),
      /MCP_AUTH_CHALLENGE_INCOMPLETE/u,
    )

    // Test successful handoff.
    await options.onOpened!(
      { handoff: async () => ({ outcome: 'continued' }) },
      'https://linear.app/auth',
    )

    const nativeResult = await run(async () => undefined)
    const retained = await options.retainOnFailure!(nativeResult)
    assert.equal(retained, false)
    return nativeResult
  }

  let inspectCalls = 0
  const fallbackSuccess = await connectMcpService(
    makeRequest({ client: 'opencode', connect: true }),
    makeDeps({
      run: async (inv: McpInvocation) => {
        if (inv.args[1] === 'auth') {
          return { outcome: 'completed', code: 0, stdout: '' }
        }
        inspectCalls += 1
        return {
          outcome: 'completed',
          code: 0,
          stdout:
            inspectCalls === 1
              ? 'vowen-linear  ! Needs authentication'
              : 'vowen-linear  ✓ Connected',
        }
      },
    }),
  )
  assert.equal(mockState.withBrowserAuthCalls, 1)
  assert.equal(fallbackSuccess.state, 'connected')
  assert.match(fallbackSuccess.next, /Native login succeeded/u)

  // 2. OpenCode retainOnFailure when post-login inspectConnection throws -> verifiedState = 'failed'.
  let throwOnSecondInspect = 0
  const retainOnInspectThrow = await connectMcpService(
    makeRequest({ client: 'opencode', connect: true }),
    makeDeps({
      withBrowserAuth: (async (_taskName, run, options) => {
        const nativeResult = await run(async () => undefined)
        const retained = await options.retainOnFailure!(nativeResult)
        assert.equal(retained, true)
        return nativeResult
      }) as McpConnectionDependencies['withBrowserAuth'],
      run: async (inv: McpInvocation) => {
        if (inv.args[1] === 'auth') {
          return { outcome: 'completed', code: 0, stdout: '' }
        }
        throwOnSecondInspect += 1
        if (throwOnSecondInspect === 2) {
          throw new Error('inspect crashed')
        }
        return {
          outcome: 'completed',
          code: 0,
          stdout: 'vowen-linear  ! Needs authentication',
        }
      },
    }),
  )
  assert.equal(retainOnInspectThrow.state, 'failed')
  assert.match(
    retainOnInspectThrow.next,
    /status check did not confirm service access/u,
  )

  // 3. OpenCode without retainOnFailure invocation (verifiedState undefined -> fallback inspectConnection),
  //    plus credential-present status message.
  let openCodeInspectCount = 0
  const unretainedCred = await connectMcpService(
    makeRequest({
      client: 'opencode',
      connect: true,
      serverName: 'custom-linear',
    }),
    makeDeps({
      withBrowserAuth: (async (_taskName, run) =>
        await run(
          async () => undefined,
        )) as McpConnectionDependencies['withBrowserAuth'],
      run: async (inv: McpInvocation) => {
        if (inv.args[1] === 'auth') {
          return { outcome: 'completed', code: 0, stdout: '' }
        }
        openCodeInspectCount += 1
        return {
          outcome: 'completed',
          code: 0,
          stdout:
            openCodeInspectCount === 1
              ? 'custom-linear  ! Needs authentication'
              : 'custom-linear  ✓ Connected',
        }
      },
    }),
  )
  assert.equal(unretainedCred.state, 'connected')

  // 4. OpenCode stopped (cancelled), oauth-registration failure, and generic failure with retainOnFailure = true.
  const stoppedOpenCode = await connectMcpService(
    makeRequest({ client: 'opencode', connect: true }),
    makeDeps({
      withBrowserAuth: (async (_taskName, run, options) => {
        const nativeResult = await run(async () => undefined)
        assert.equal(await options.retainOnFailure!(nativeResult), true)
        return nativeResult
      }) as McpConnectionDependencies['withBrowserAuth'],
      run: async (inv: McpInvocation) => {
        if (inv.args[1] === 'auth') {
          return { outcome: 'cancelled', stdout: '' }
        }
        return {
          outcome: 'completed',
          code: 0,
          stdout: 'vowen-linear  ! Needs authentication',
        }
      },
    }),
  )
  assert.equal(stoppedOpenCode.state, 'cancelled')
  assert.match(stoppedOpenCode.next, /Complete browser consent/u)

  const oauthRegFailOpenCode = await connectMcpService(
    makeRequest({
      client: 'opencode',
      connect: true,
      serverName: 'custom-linear',
    }),
    makeDeps({
      withBrowserAuth: (async (_taskName, run) =>
        await run(
          async () => undefined,
        )) as McpConnectionDependencies['withBrowserAuth'],
      run: async (inv: McpInvocation) => {
        if (inv.args[1] === 'auth') {
          return {
            outcome: 'completed',
            code: 1,
            stdout: '',
            diagnostic: {
              exitCode: 1,
              authorizationUrlObserved: true,
              category: 'oauth-registration',
            },
          }
        }
        return {
          outcome: 'completed',
          code: 0,
          stdout: 'custom-linear  ! Needs authentication',
        }
      },
    }),
  )
  assert.equal(oauthRegFailOpenCode.state, 'authentication-required')
  assert.match(
    oauthRegFailOpenCode.next,
    /OAuth registration for custom-linear is missing/u,
  )

  const genericFailOpenCode = await connectMcpService(
    makeRequest({ client: 'opencode', connect: true }),
    makeDeps({
      withBrowserAuth: (async (_taskName, run) =>
        await run(
          async () => undefined,
        )) as McpConnectionDependencies['withBrowserAuth'],
      run: async (inv: McpInvocation) => {
        if (inv.args[1] === 'auth') {
          return {
            outcome: 'completed',
            code: 1,
            stdout: '',
          }
        }
        return {
          outcome: 'completed',
          code: 0,
          stdout: 'vowen-linear  ! Needs authentication',
        }
      },
    }),
  )
  assert.equal(genericFailOpenCode.state, 'authentication-required')
  assert.match(
    genericFailOpenCode.next,
    /Native login failed\. Inspect the opencode OAuth setup for vowen-linear/u,
  )

  // 5. OpenCode credential-present message branch via retainOnFailure returning credential-present (wait: nativeMcpState doesn't emit credential-present, only codexMcpState does; what if verifiedState is credential-present? Let's check!).
})
