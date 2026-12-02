import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

class MockExitError extends Error {
  readonly code: number

  constructor(code: number) {
    super(`MockExit(${code})`)
    this.code = code
  }
}

interface SpawnRecord {
  readonly args: readonly string[]
  readonly command: string
  readonly options: Record<string, unknown> | undefined
}

interface IndexMockState {
  readonly activateCalls: Array<{ ci: boolean }>
  readonly cleanupCalls: Array<{
    directory: string | undefined
    options: unknown
  }>
  envMap: Record<string, string | undefined>
  fnoxOk: boolean
  installServiceCode: number
  readonly logs: string[]
  parseMcpShouldThrow: boolean
  repoRoot: string
  repoSetupFiles: string[]
  scriptArgs: string[]
  readonly spawnCalls: SpawnRecord[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => { status: number | null; stdout?: string }
  stepOkMap: Record<string, boolean>
  readonly writeCodexCalls: Array<{ repoRoot: string; servers: unknown }>
}

const initialRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-setup-index-'),
)

const MOCK_KEY = Symbol.for('vowen.test.setupIndexMocks')
const mockState: IndexMockState = {
  activateCalls: [],
  cleanupCalls: [],
  envMap: {},
  fnoxOk: true,
  installServiceCode: 0,
  logs: [],
  parseMcpShouldThrow: false,
  repoRoot: initialRepoRoot,
  repoSetupFiles: [],
  scriptArgs: [],
  spawnCalls: [],
  spawnHandler() {
    return { status: 0, stdout: '' }
  },
  stepOkMap: {},
  writeCodexCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:setup-index-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupIndexMocks')]
          export function getScriptArgs() {
            return [...state.scriptArgs]
          }
          export function scriptStdio(stdio) {
            return stdio
          }
          export function getScriptLogger() {
            return {
              error(msg) { state.logs.push('error:' + msg) },
              fail(msg) { state.logs.push('fail:' + msg) },
              info(msg) { state.logs.push('info:' + msg) },
              log(msg) { state.logs.push('log:' + msg) },
              warn(msg) { state.logs.push('warn:' + msg) },
            }
          }
        `,
      }
    }
    if (url === 'mock:setup-index-runtime') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupIndexMocks')]
          export function getEnvValue(name) {
            return state.envMap[name]
          }
        `,
      }
    }
    if (url === 'mock:setup-index-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupIndexMocks')]
          export function spawnSync(command, args, options) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:setup-index-mcp-config') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupIndexMocks')]
          export function parseCanonicalMcpConfig(text) {
            if (state.parseMcpShouldThrow) {
              throw new Error('bad mcp config')
            }
            return JSON.parse(text).mcpServers ?? {}
          }
          export function writeCodexAdapters(repoRoot, servers) {
            state.writeCodexCalls.push({ repoRoot, servers })
          }
        `,
      }
    }
    if (url === 'mock:setup-index-repo-setup') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupIndexMocks')]
          export function discoverRepoSetup() {
            return [...state.repoSetupFiles]
          }
        `,
      }
    }
    if (url === 'mock:setup-index-balancer') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupIndexMocks')]
          export async function installService() {
            return state.installServiceCode
          }
        `,
      }
    }
    if (url === 'mock:setup-index-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          const state = globalThis[Symbol.for('vowen.test.setupIndexMocks')]
          export const REPO_ROOT = state.repoRoot
          export const SECURITY_TOOLS_INSTALL_PATH = path.join(state.repoRoot, 'security-tools.mts')
        `,
      }
    }
    if (url === 'mock:setup-index-installers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupIndexMocks')]
          export async function setupFnox() {
            return state.fnoxOk
          }
        `,
      }
    }
    if (url === 'mock:setup-index-pnpm-path') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupIndexMocks')]
          export function activateManagedPnpm(opts) {
            state.activateCalls.push(opts)
          }
        `,
      }
    }
    if (url === 'mock:setup-index-tls-cleanup') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupIndexMocks')]
          export function cleanupRuntimeTlsTrust(directory, options) {
            state.cleanupCalls.push({ directory, options })
          }
        `,
      }
    }
    const ecoMatch = /^mock:setup-index-eco-(.+)$/.exec(url)
    if (ecoMatch) {
      const fnName = ecoMatch[1]!
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupIndexMocks')]
          export async function ${fnName}() {
            const ok = state.stepOkMap[${JSON.stringify(fnName)}] ?? true
            return { ok }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/setup/index.mts')) {
      const map: Record<string, string> = {
        '../ai/balancer/service.mts': 'mock:setup-index-balancer',
        '../mcp/config.mts': 'mock:setup-index-mcp-config',
        '../member/repo-setup.mts': 'mock:setup-index-repo-setup',
        '../paths.mts': 'mock:setup-index-paths',
        '../paths/runtime.mts': 'mock:setup-index-runtime',
        '../process/child-process.mts': 'mock:setup-index-child-process',
        '../process/script-output.mts': 'mock:setup-index-script-output',
        './brew.mts': 'mock:setup-index-eco-setupBrew',
        './developer-tools.mts': 'mock:setup-index-eco-setupDeveloperTools',
        './go.mts': 'mock:setup-index-eco-setupGo',
        './lib/pnpm-path.mjs': 'mock:setup-index-pnpm-path',
        './python.mts': 'mock:setup-index-eco-setupPython',
        './refero.mts': 'mock:setup-index-eco-setupRefero',
        './rust/index.mts': 'mock:setup-index-eco-setupRust',
        './security/lib/installers.mts': 'mock:setup-index-installers',
        './tls/trust/cleanup.mjs': 'mock:setup-index-tls-cleanup',
        './xcode-license.mts': 'mock:setup-index-eco-setupXcodeLicense',
      }
      if (specifier in map) {
        return { shortCircuit: true, url: map[specifier]! }
      }
    }
    return nextResolve(specifier, context)
  },
})

const indexModule = await import('../../../../.vowen/scripts/setup/index.mts')
const {
  SCRIPT_META,
  allStepsOk,
  assertNoSetupArgs,
  formatSummaryLines,
  generateCodexAdapters,
  main,
  run,
} = indexModule

const scriptPath = fileURLToPath(
  new URL('../../../../.vowen/scripts/setup/index.mts', import.meta.url),
)

function resetMocks(): void {
  mockState.activateCalls.length = 0
  mockState.cleanupCalls.length = 0
  mockState.envMap = {}
  mockState.fnoxOk = true
  mockState.installServiceCode = 0
  mockState.logs.length = 0
  mockState.parseMcpShouldThrow = false
  mockState.repoSetupFiles = []
  mockState.scriptArgs = []
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({ status: 0, stdout: '' })
  mockState.stepOkMap = {}
  mockState.writeCodexCalls.length = 0
}

describe('setup/index.mts', () => {
  after(() => {
    hooks.deregister()
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
    rmSync(initialRepoRoot, { recursive: true, force: true })
  })

  it('provides pure helpers for step status, arg validation, summary formatting, and spawn runner', () => {
    resetMocks()
    assert.equal(SCRIPT_META.json, 'result')

    assert.equal(
      allStepsOk([
        ['a', true],
        ['b', true],
      ]),
      true,
    )
    assert.equal(
      allStepsOk([
        ['a', true],
        ['b', false],
      ]),
      false,
    )

    assertNoSetupArgs([])
    assert.throws(
      () => assertNoSetupArgs(['--skip-tools']),
      /Setup argument refused/u,
    )

    assert.deepEqual(
      formatSummaryLines([
        ['TLS trust', true],
        ['Token', false],
      ]),
      ['  ✓ TLS trust', '  ✗ Token'],
    )

    assert.equal(run('/tmp/step.mts'), true)
    assert.equal(mockState.spawnCalls[0]!.args[1], '/tmp/step.mts')

    mockState.spawnHandler = () => ({ status: 1 })
    assert.equal(run('/tmp/fail.mts', ['--flag']), false)
    assert.deepEqual(mockState.spawnCalls[1]!.args, [
      '--experimental-strip-types',
      '/tmp/fail.mts',
      '--flag',
    ])
  })

  it('generates codex adapters with or without .mcp.json and catches errors', t => {
    resetMocks()
    const mcpPath = path.join(initialRepoRoot, '.mcp.json')
    t.after(() => rmSync(mcpPath, { force: true }))

    assert.equal(generateCodexAdapters(), true)
    assert.deepEqual(mockState.writeCodexCalls, [
      { repoRoot: initialRepoRoot, servers: {} },
    ])

    writeFileSync(
      mcpPath,
      JSON.stringify({ mcpServers: { demo: { command: 'node' } } }),
      'utf8',
    )
    assert.equal(generateCodexAdapters(), true)
    assert.deepEqual(mockState.writeCodexCalls[1], {
      repoRoot: initialRepoRoot,
      servers: { demo: { command: 'node' } },
    })

    mockState.parseMcpShouldThrow = true
    assert.equal(generateCodexAdapters(), false)
    assert.ok(
      mockState.logs.some(entry =>
        entry.includes('error:Codex adapters — bad mcp config'),
      ),
    )
  })

  it('validates TLS bootstrap conflicts, failures, and successful relaunch + cleanup', async t => {
    resetMocks()
    const originalExecArgv = process.execArgv
    const originalArgv = process.argv
    t.after(() => {
      process.execArgv = originalExecArgv
      process.argv = originalArgv
    })

    // Conflicting TLS flag
    process.execArgv = ['--use-system-ca']
    await assert.rejects(
      () => main(),
      /Node TLS startup flags conflict with the vowen filtered CA policy/u,
    )

    // Bootstrapped env set, but --check-bootstrap fails -> falls through to bootstrapTlsTrust()
    resetMocks()
    mockState.envMap = { VOWEN_TLS_TRUST_BOOTSTRAPPED: '1' }
    process.execArgv = []
    mockState.spawnHandler = () => ({ status: 1 })
    await assert.rejects(() => main(), /persistent TLS trust bootstrap failed/u)
    assert.ok(
      mockState.spawnCalls.some(c => c.args.includes('--check-bootstrap')),
    )
    assert.ok(mockState.spawnCalls.some(c => c.args.includes('--bootstrap')))

    // Successful bootstrap + relaunch + cleanup with status 0 and status null
    for (const relaunchStatus of [0, null] as const) {
      resetMocks()
      mockState.envMap = {
        VOWEN_TLS_TRUST_RUNTIME_DIRECTORY: '/tmp/inherited-dir',
      }
      process.execArgv = ['--experimental-strip-types', '--use-openssl-ca']
      process.argv = ['node', scriptPath, '--extra']
      t.mock.method(process, 'exit', ((code?: number) => {
        throw new MockExitError(code ?? 0)
      }) as typeof process.exit)

      mockState.spawnHandler = (_cmd, args) => {
        if (args.includes('--bootstrap')) {
          return {
            status: 0,
            stdout:
              'VOWEN_TLS_TRUST_RUNTIME_DIRECTORY=/tmp/vowen-tls-runtime-abc\n=ignored\nNODE_EXTRA_CA_CERTS=/tmp/ca.pem\r\n',
          }
        }
        return { status: relaunchStatus }
      }

      await assert.rejects(
        () => main(),
        error =>
          error instanceof MockExitError &&
          error.code === (relaunchStatus ?? 1),
      )
      assert.equal(mockState.cleanupCalls.length, 1)
      assert.deepEqual(mockState.cleanupCalls[0], {
        directory: '/tmp/vowen-tls-runtime-abc',
        options: { inheritedDirectory: '/tmp/inherited-dir' },
      })
      const relaunchCall = mockState.spawnCalls.find(
        c => !c.args.includes('--bootstrap'),
      )!
      assert.deepEqual(relaunchCall.args, [
        '--experimental-strip-types',
        '--use-openssl-ca',
        path.resolve(scriptPath),
        '--extra',
      ])
    }
  })

  it('runs all setup steps, handles failures and successes, and discovers repo setup scripts', async t => {
    const originalExitCode = process.exitCode
    t.after(() => {
      process.exitCode = originalExitCode
    })

    // All steps pass
    resetMocks()
    process.exitCode = undefined
    mockState.envMap = { CI: '1', VOWEN_TLS_TRUST_BOOTSTRAPPED: '1' }
    mockState.repoSetupFiles = ['scripts/repo/setup/native-host.mts']
    await main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.activateCalls, [{ ci: true }])
    assert.ok(
      mockState.logs.some(entry =>
        entry.includes('log:All setup steps complete.'),
      ),
    )
    assert.ok(
      mockState.spawnCalls.some(c =>
        c.args[1]?.endsWith('scripts/repo/setup/native-host.mts'),
      ),
    )

    // Tools step fails (skips activateManagedPnpm & setupFnox) + service fails
    resetMocks()
    process.exitCode = undefined
    mockState.envMap = { VOWEN_TLS_TRUST_BOOTSTRAPPED: '1' }
    mockState.installServiceCode = 1
    mockState.stepOkMap = { setupRust: false }
    mockState.spawnHandler = (_cmd, args) => {
      if (args[1]?.endsWith('/tools.mjs')) {
        return { status: 1 }
      }
      return { status: 0 }
    }
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.activateCalls.length, 0)
    assert.ok(
      mockState.logs.some(entry =>
        entry.includes('warn:Some steps failed — see above.'),
      ),
    )
  })

  it('CLI entrypoint responds to --describe and executes main() via isMainModule', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-setup-index-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const describeRun = spawnSync(
      process.execPath,
      ['--experimental-strip-types', scriptPath, '--describe'],
      { encoding: 'utf8' },
    )
    assert.equal(describeRun.status, 0, describeRun.stderr)
    assert.match(describeRun.stdout, /full repo setup wizard/u)

    const preload = path.join(dir, 'preload.mjs')
    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
import path from 'node:path'
const tempRoot = ${JSON.stringify(dir)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-paths') {
      return { format: 'module', shortCircuit: true, source: 'export const REPO_ROOT = ' + JSON.stringify(tempRoot) + '; export const SECURITY_TOOLS_INSTALL_PATH = ${JSON.stringify(path.join(dir, 'sec.mts'))}' }
    }
    if (url === 'mock:cli-child-process') {
      return { format: 'module', shortCircuit: true, source: 'export function spawnSync() { return { status: 0, stdout: "" } }' }
    }
    if (url === 'mock:cli-mcp') {
      return { format: 'module', shortCircuit: true, source: 'export function parseCanonicalMcpConfig() { return {} } export function writeCodexAdapters() {}' }
    }
    if (url === 'mock:cli-repo-setup') {
      return { format: 'module', shortCircuit: true, source: 'export function discoverRepoSetup() { return [] }' }
    }
    if (url === 'mock:cli-balancer') {
      return { format: 'module', shortCircuit: true, source: 'export async function installService() { return 0 }' }
    }
    if (url === 'mock:cli-installers') {
      return { format: 'module', shortCircuit: true, source: 'export async function setupFnox() { return true }' }
    }
    if (url === 'mock:cli-pnpm') {
      return { format: 'module', shortCircuit: true, source: 'export function activateManagedPnpm() {}' }
    }
    if (url.startsWith('mock:cli-eco-')) {
      const fn = url.slice('mock:cli-eco-'.length)
      return { format: 'module', shortCircuit: true, source: 'export async function ' + fn + '() { return { ok: true } }' }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/setup/index.mts')) {
      const map = {
        '../ai/balancer/service.mts': 'mock:cli-balancer',
        '../mcp/config.mts': 'mock:cli-mcp',
        '../member/repo-setup.mts': 'mock:cli-repo-setup',
        '../paths.mts': 'mock:cli-paths',
        '../process/child-process.mts': 'mock:cli-child-process',
        './brew.mts': 'mock:cli-eco-setupBrew',
        './developer-tools.mts': 'mock:cli-eco-setupDeveloperTools',
        './go.mts': 'mock:cli-eco-setupGo',
        './lib/pnpm-path.mjs': 'mock:cli-pnpm',
        './python.mts': 'mock:cli-eco-setupPython',
        './refero.mts': 'mock:cli-eco-setupRefero',
        './rust/index.mts': 'mock:cli-eco-setupRust',
        './security/lib/installers.mts': 'mock:cli-installers',
        './xcode-license.mts': 'mock:cli-eco-setupXcodeLicense',
      }
      if (specifier in map) {
        return { shortCircuit: true, url: map[specifier] }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
      'utf8',
    )

    const cliRun = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--import', preload, scriptPath],
      {
        encoding: 'utf8',
        env: { ...process.env, VOWEN_TLS_TRUST_BOOTSTRAPPED: '1' },
      },
    )
    assert.equal(cliRun.status, 0, cliRun.stderr)
    assert.match(cliRun.stdout, /All setup steps complete\./u)
  })
})
