import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { MCP_PROVIDER_NAMES } from '../../../../.vowen/scripts/mcp/providers.mts'
import type { PortableMcpServers } from '../../../../.vowen/scripts/mcp/config/util.mts'
import type {
  McpConnectionDependencies,
  McpConnectionRequest,
} from '../../../../.vowen/scripts/mcp/connection/service.mts'
import type { McpConnectionStatus } from '../../../../.vowen/scripts/mcp/connection/state.mts'

interface ConnectMockState {
  canonicalServers: PortableMcpServers
  connectCalls: Array<{
    req: McpConnectionRequest
    deps: McpConnectionDependencies
  }>
  connectHandler: (
    req: McpConnectionRequest,
    deps: McpConnectionDependencies,
  ) => Promise<McpConnectionStatus>
  env: Record<string, string | undefined>
  logs: string[]
  readConfigCalls: string[]
  scriptArgs: string[]
  signInCalls: number
  signInResult: boolean
  signOutCalls: Array<{
    client: string
    command: string
    cwd: string
    timeoutMs: number
  }>
  signOutResult: number
  whichCalls: Array<{ cmd: string; opts: unknown }>
  whichResult: string | string[] | null
  writeConfigCalls: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.mcpConnectMocks')
const CLI_PATH = path.resolve(process.cwd(), '.vowen/scripts/mcp/connect.mts')
const CLI_URL = pathToFileURL(CLI_PATH).href

function defaultStatus(req: McpConnectionRequest): McpConnectionStatus {
  return {
    provider: req.provider,
    client: req.client,
    server: req.serverName ?? req.provider,
    state: 'connected',
    next: 'Ready.',
  }
}

const mockState: ConnectMockState = {
  canonicalServers: {},
  connectCalls: [],
  connectHandler: async req => defaultStatus(req),
  env: {},
  logs: [],
  readConfigCalls: [],
  scriptArgs: [],
  signInCalls: 0,
  signInResult: true,
  signOutCalls: [],
  signOutResult: 0,
  whichCalls: [],
  whichResult: '/usr/local/bin/codex',
  writeConfigCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:connect-env') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpConnectMocks')]
          export function getEnvValue(key) {
            return state.env[key]
          }
        `,
      }
    }
    if (url === 'mock:connect-which') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpConnectMocks')]
          export function whichSync(cmd, opts) {
            state.whichCalls.push({ cmd, opts })
            return state.whichResult
          }
        `,
      }
    }
    if (url === 'mock:connect-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpConnectMocks')]
          const logger = {
            info(msg) { state.logs.push(msg) },
            log(msg) { state.logs.push(msg) },
            warn(msg) { state.logs.push(msg) },
            error(msg) { state.logs.push(msg) },
            fail(msg) { state.logs.push(msg) },
          }
          export function getScriptArgs() { return state.scriptArgs }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === 'mock:connect-config') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpConnectMocks')]
          export function readCanonicalMcpConfig(root) {
            state.readConfigCalls.push(root)
            return state.canonicalServers
          }
          export function writeMcpClientConfigs(root) {
            state.writeConfigCalls.push(root)
          }
        `,
      }
    }
    if (url === 'mock:connect-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export async function runMcpCommand() {
            throw new Error('runMcpCommand should not be called directly in unit test')
          }
        `,
      }
    }
    if (url === 'mock:connect-service') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpConnectMocks')]
          export async function connectMcpService(req, deps) {
            state.connectCalls.push({ req, deps })
            return state.connectHandler(req, deps)
          }
        `,
      }
    }
    if (url === 'mock:connect-open-url') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export async function openMcpAuthorizationUrl() {}`,
      }
    }
    if (url === 'mock:connect-slack-login') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpConnectMocks')]
          export async function signInToSlack() {
            state.signInCalls += 1
            return state.signInResult
          }
        `,
      }
    }
    if (url === 'mock:connect-slack-logout') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpConnectMocks')]
          export async function signOutOfSlack(client, command, cwd, timeoutMs) {
            state.signOutCalls.push({ client, command, cwd, timeoutMs })
            return state.signOutResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === CLI_URL) {
      const mapping: Record<string, string> = {
        '../env/rewire.mts': 'mock:connect-env',
        '../exe/path/which.mts': 'mock:connect-which',
        '../process/script-output.mts': 'mock:connect-script-output',
        './config.mts': 'mock:connect-config',
        './connection/process.mts': 'mock:connect-process',
        './connection/service.mts': 'mock:connect-service',
        './connection/open-url.mts': 'mock:connect-open-url',
        './auth/slack/login.mts': 'mock:connect-slack-login',
        './auth/slack/logout.mts': 'mock:connect-slack-logout',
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
  connectMcpServices,
  connectionResultsAreReady,
  main,
  parseMcpConnectArguments,
  resolveDefaultMcpClient,
  resolveMcpClientCommand,
  resolveMcpServerNameForSelection,
} = await import('../../../../.vowen/scripts/mcp/connect.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.canonicalServers = {}
  mockState.connectCalls.length = 0
  mockState.connectHandler = async req => defaultStatus(req)
  mockState.env = {}
  mockState.logs.length = 0
  mockState.readConfigCalls.length = 0
  mockState.scriptArgs = []
  mockState.signInCalls = 0
  mockState.signInResult = true
  mockState.signOutCalls.length = 0
  mockState.signOutResult = 0
  mockState.whichCalls.length = 0
  mockState.whichResult = '/usr/local/bin/codex'
  mockState.writeConfigCalls.length = 0
}

function allProviderServers(): PortableMcpServers {
  return {
    'feet-slack': { kind: 'http', url: 'https://mcp.slack.com/mcp' },
    'vowen-linear': { kind: 'http', url: 'https://mcp.linear.app/mcp' },
    'vowen-notion': { kind: 'http', url: 'https://mcp.notion.com/mcp' },
    'vowen-readme': { kind: 'http', url: 'https://docs.readme.com/mcp' },
    'vowen-refero': { kind: 'http', url: 'https://api.refero.design/mcp' },
    'vowen-sanity': { kind: 'http', url: 'https://mcp.sanity.io' },
  }
}

function withProcessEnv(
  t: test.TestContext,
  overrides: Record<string, string | undefined>,
): void {
  const keys = Object.keys(overrides)
  const previous = new Map<string, string | undefined>()
  for (const key of keys) {
    previous.set(key, process.env[key])
    const value = overrides[key]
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

test('resolveDefaultMcpClient detects active client or throws when missing', () => {
  assert.equal(resolveDefaultMcpClient({ CODEX_THREAD_ID: 't-1' }), 'codex')
  assert.throws(
    () => resolveDefaultMcpClient({}),
    /MCP client detection failed/,
  )
})

test('resolveMcpClientCommand returns string path or undefined', () => {
  resetMocks()
  mockState.whichResult = '/opt/homebrew/bin/claude'
  assert.equal(resolveMcpClientCommand('claude'), '/opt/homebrew/bin/claude')
  assert.deepEqual(mockState.whichCalls[0], {
    cmd: 'claude',
    opts: { nothrow: true },
  })

  mockState.whichResult = null
  assert.equal(resolveMcpClientCommand('opencode'), undefined)
})

test('parseMcpConnectArguments parses options, selections, defaults, and errors', t => {
  withProcessEnv(t, {
    VOWEN_MCP_CLIENT: undefined,
    CODEX_THREAD_ID: 'thread-1',
    CODEX_INTERNAL_ORIGINATOR: undefined,
    CLAUDECODE: undefined,
    CLAUDE_CODE_ENTRYPOINT: undefined,
    OPENCODE_CONFIG: undefined,
    OPENCODE_CONFIG_CONTENT: undefined,
    OPENCODE_CONFIG_DIR: undefined,
  })

  assert.deepEqual(parseMcpConnectArguments([]), {
    client: 'codex',
    providers: MCP_PROVIDER_NAMES,
    selection: 'all',
    reauthenticate: false,
    connect: true,
    timeoutMs: 180_000,
  })

  assert.deepEqual(
    parseMcpConnectArguments(['notion', '--refresh', '--json'], {
      defaultClient: 'opencode',
    }),
    {
      client: 'opencode',
      providers: ['notion'],
      selection: 'notion',
      reauthenticate: true,
      connect: true,
      timeoutMs: 180_000,
    },
  )

  assert.deepEqual(
    parseMcpConnectArguments(['feet-slack', '--client', 'claude', '--status']),
    {
      client: 'claude',
      providers: ['slack'],
      selection: 'feet-slack',
      reauthenticate: false,
      connect: false,
      timeoutMs: 180_000,
    },
  )

  assert.throws(
    () => parseMcpConnectArguments(['--client', 'cursor']),
    /Invalid MCP client/,
  )
  assert.throws(
    () => parseMcpConnectArguments(['unknown-provider']),
    /Invalid MCP provider/,
  )
  assert.throws(
    () => parseMcpConnectArguments(['slack', '--status', '--refresh']),
    /--refresh cannot be used with --status\./,
  )
  assert.throws(
    () => parseMcpConnectArguments(['slack', 'notion']),
    /Expected one registered provider or all/,
  )
})

test('connectionResultsAreReady evaluates readiness across states and auth types', () => {
  assert.equal(
    connectionResultsAreReady([
      {
        provider: 'slack',
        client: 'codex',
        server: 'feet-slack',
        state: 'authenticated',
        next: '',
      },
      {
        provider: 'notion',
        client: 'codex',
        server: 'vowen-notion',
        state: 'connected',
        next: '',
      },
      {
        provider: 'linear',
        client: 'codex',
        server: 'vowen-linear',
        state: 'credential-present',
        next: '',
      },
      {
        provider: 'readme',
        client: 'codex',
        server: 'vowen-readme',
        state: 'configured',
        next: '',
      },
    ]),
    true,
  )

  assert.equal(
    connectionResultsAreReady([
      {
        provider: 'notion',
        client: 'codex',
        server: 'vowen-notion',
        state: 'configured',
        next: '',
      },
    ]),
    false,
  )

  assert.equal(
    connectionResultsAreReady([
      {
        provider: 'slack',
        client: 'codex',
        server: 'feet-slack',
        state: 'needs-auth',
        next: '',
      },
    ]),
    false,
  )
})

test('resolveMcpServerNameForSelection resolves exact, prefixed, and provider fallback names', () => {
  const servers = {
    'feet-slack': {},
    'vowen-slack': {},
    'vowen-notion': {},
    custom: {},
  }
  assert.equal(
    resolveMcpServerNameForSelection(servers, 'slack', { selection: 'slack' }),
    'feet-slack',
  )
  assert.equal(
    resolveMcpServerNameForSelection(servers, 'slack', {
      selection: 'vowen-slack',
    }),
    'vowen-slack',
  )
  assert.equal(
    resolveMcpServerNameForSelection(servers, 'notion', {
      selection: 'custom',
    }),
    'custom',
  )
  assert.equal(
    resolveMcpServerNameForSelection({ 'vowen-notion': {} }, 'notion', {
      selection: 'notion',
    }),
    'vowen-notion',
  )
  assert.equal(
    resolveMcpServerNameForSelection({ 'vowen-notion': {} }, 'notion', {
      selection: 'missing',
    }),
    'vowen-notion',
  )
  assert.equal(resolveMcpServerNameForSelection({}, 'notion'), undefined)
})

test('connectMcpServices throws when configured server is missing from canonical config', async () => {
  resetMocks()
  mockState.canonicalServers = {}
  await assert.rejects(
    connectMcpServices({
      client: 'codex',
      providers: ['notion'],
      selection: 'notion',
      connect: true,
      timeoutMs: 1000,
    }),
    (err: Error & { code?: string; serverName?: string }) => {
      assert.equal(err.code, 'MCP_SERVER_NOT_FOUND')
      assert.equal(err.serverName, 'notion')
      assert.match(err.message, /not found/)
      return true
    },
  )

  await assert.rejects(
    connectMcpServices({
      client: 'codex',
      providers: ['notion'],
      selection: 'all',
      connect: true,
      timeoutMs: 1000,
    }),
    (err: Error & { code?: string; serverName?: string }) => {
      assert.equal(err.code, 'MCP_SERVER_NOT_FOUND')
      assert.equal(err.serverName, 'notion')
      return true
    },
  )
})

test('connectMcpServices connects http and stdio servers and handles status mode', async () => {
  resetMocks()
  mockState.canonicalServers = {
    ...allProviderServers(),
    'vowen-slack': {
      kind: 'stdio',
      command: 'node',
      args: ['slack.mjs'],
    },
  }

  const allResult = await connectMcpServices({
    client: 'codex',
    providers: MCP_PROVIDER_NAMES,
    selection: 'all',
    connect: true,
    timeoutMs: 5000,
  })
  assert.equal(allResult.exitCode, 0)
  assert.equal(allResult.data.length, MCP_PROVIDER_NAMES.length)
  assert.equal(mockState.writeConfigCalls.length, 1)
  assert.equal(mockState.connectCalls.length, MCP_PROVIDER_NAMES.length)
  assert.ok(
    mockState.logs.some(line =>
      line.includes('Connecting slack through codex with Browse.'),
    ),
  )

  resetMocks()
  mockState.canonicalServers = {
    'vowen-slack': {
      kind: 'stdio',
      command: 'node',
      args: ['slack.mjs'],
    },
  }
  mockState.connectHandler = async req => ({
    provider: req.provider,
    client: req.client,
    server: req.serverName ?? req.provider,
    state: 'needs-auth',
    next: 'Authenticate.',
  })

  const statusResult = await connectMcpServices({
    client: 'claude',
    providers: ['slack'],
    selection: 'vowen-slack',
    connect: false,
    timeoutMs: 5000,
  })
  assert.equal(statusResult.exitCode, 1)
  assert.equal(mockState.writeConfigCalls.length, 0)
  assert.equal(mockState.connectCalls[0]?.req.registration, undefined)
  assert.equal(
    mockState.logs.some(line => line.includes('Connecting ')),
    false,
  )
})

test('main handles slack login, slack logout, unsupported auth providers, and CI/non-CI connect', async () => {
  // Unsupported auth provider
  resetMocks()
  mockState.scriptArgs = ['notion', 'login', '--client', 'codex']
  await assert.rejects(main(), /Unsupported MCP auth provider "notion"/)

  // Login cancelled by signInToSlack returning false
  resetMocks()
  mockState.scriptArgs = ['slack', 'login', '--client', 'codex']
  mockState.signInResult = false
  assert.deepEqual(await main(), { exitCode: 1, data: [] })
  assert.equal(mockState.signInCalls, 1)

  // Login succeeds -> connectMcpServices with connect=true, reauthenticate=true
  resetMocks()
  mockState.canonicalServers = allProviderServers()
  mockState.scriptArgs = ['feet-slack', 'login', '--client', 'codex']
  mockState.signInResult = true
  const loginRes = await main()
  assert.equal(loginRes.exitCode, 0)
  assert.equal(mockState.signInCalls, 1)
  assert.equal(mockState.connectCalls[0]?.req.reauthenticate, true)
  assert.equal(mockState.connectCalls[0]?.req.connect, true)

  // Logout fails when client command is missing
  resetMocks()
  mockState.scriptArgs = ['slack', 'logout', '--client', 'codex']
  mockState.whichResult = null
  await assert.rejects(main(), /Native MCP client codex is unavailable/)

  // Logout succeeds when client command exists
  resetMocks()
  mockState.scriptArgs = ['slack', 'logout', '--client', 'codex']
  mockState.whichResult = '/usr/local/bin/codex'
  mockState.signOutResult = 0
  assert.deepEqual(await main(), { exitCode: 0, data: [] })
  assert.equal(mockState.signOutCalls.length, 1)
  assert.equal(mockState.signOutCalls[0]?.client, 'codex')
  assert.equal(mockState.signOutCalls[0]?.command, '/usr/local/bin/codex')

  // Implicit slack connect outside CI calls signInToSlack
  resetMocks()
  mockState.canonicalServers = allProviderServers()
  mockState.scriptArgs = ['slack', '--client', 'codex']
  mockState.signInResult = false
  assert.deepEqual(await main(), { exitCode: 1, data: [] })
  assert.equal(mockState.signInCalls, 1)

  resetMocks()
  mockState.canonicalServers = allProviderServers()
  mockState.scriptArgs = ['feet-slack', '--client', 'codex']
  mockState.signInResult = true
  const slackConnectRes = await main()
  assert.equal(slackConnectRes.exitCode, 0)
  assert.equal(mockState.signInCalls, 1)
  assert.equal(mockState.connectCalls[0]?.req.reauthenticate, true)

  // Implicit slack connect in CI or with non-slack provider skips signInToSlack
  resetMocks()
  mockState.canonicalServers = allProviderServers()
  mockState.env['CI'] = 'true'
  mockState.scriptArgs = ['slack', '--client', 'codex']
  const ciRes = await main()
  assert.equal(ciRes.exitCode, 0)
  assert.equal(mockState.signInCalls, 0)
  assert.equal(mockState.connectCalls[0]?.req.reauthenticate, false)
})

test('connect.mts CLI entrypoint handles --describe, --help, and runMain execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mcp-connect-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const describeRun = spawnSync(
    process.execPath,
    [CLI_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'connect.mts')
  assert.match(manifest.description, /Connects vowen providers/)

  const helpRun = spawnSync(process.execPath, [CLI_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm mcp/)

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const cliUrl = ${JSON.stringify(CLI_URL)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-config') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function readCanonicalMcpConfig() {
            return { 'vowen-notion': { kind: 'http', url: 'https://mcp.notion.com/mcp' } }
          }
          export function writeMcpClientConfigs() {}
        \`,
      }
    }
    if (url === 'mock:cli-which') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export function whichSync() { return '/usr/local/bin/codex' }\`,
      }
    }
    if (url === 'mock:cli-service') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export async function connectMcpService(req) {
            return {
              provider: req.provider,
              client: req.client,
              server: req.serverName,
              state: 'connected',
              next: 'Ready.',
            }
          }
        \`,
      }
    }
    if (url === 'mock:cli-noop') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export async function runMcpCommand() { return { outcome: 'completed', code: 0 } }
          export async function openMcpAuthorizationUrl() {}
          export async function signInToSlack() { return true }
          export async function signOutOfSlack() { return 0 }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === cliUrl) {
      if (specifier === './config.mts') return { shortCircuit: true, url: 'mock:cli-config' }
      if (specifier === '../exe/path/which.mts') return { shortCircuit: true, url: 'mock:cli-which' }
      if (specifier === './connection/service.mts') return { shortCircuit: true, url: 'mock:cli-service' }
      if (
        specifier === './connection/process.mts' ||
        specifier === './connection/open-url.mts' ||
        specifier === './auth/slack/login.mts' ||
        specifier === './auth/slack/logout.mts'
      ) {
        return { shortCircuit: true, url: 'mock:cli-noop' }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const cliRun = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      CLI_PATH,
      'notion',
      '--client',
      'codex',
      '--json',
    ],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  const payload = JSON.parse(cliRun.stdout) as {
    data: McpConnectionStatus[]
  }
  assert.equal(payload.data.length, 1)
  assert.equal(payload.data[0]?.provider, 'notion')
  assert.equal(payload.data[0]?.state, 'connected')
})
