import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'

import {
  SERVICE_LABEL,
  SERVICE_NAME,
  WATCHDOG_LABEL,
  WATCHDOG_NAME,
} from '../../../../../../.vowen/scripts/ai/balancer/service/units.mts'

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-service-test-'))
const tempRepoRoot = path.join(tempRoot, 'repo')
const tempHome = path.join(tempRoot, 'home')
const tempVowenDir = path.join(tempRoot, 'vowen-dir')
mkdirSync(tempRepoRoot, { recursive: true })
mkdirSync(tempHome, { recursive: true })
mkdirSync(tempVowenDir, { recursive: true })

const PROXY_RELATIVE_PATH = '.vowen/scripts/ai/balancer/proxy.mts'

function ensureDummyProxy(present: boolean): string {
  const proxyFile = path.join(tempRepoRoot, ...PROXY_RELATIVE_PATH.split('/'))
  if (present) {
    mkdirSync(path.dirname(proxyFile), { recursive: true })
    writeFileSync(proxyFile, '// test proxy\n', 'utf8')
  } else if (existsSync(proxyFile)) {
    unlinkSync(proxyFile)
  }
  return proxyFile
}

interface SpawnCall {
  cmd: string
  args: string[]
  options: unknown
}

interface ServiceMockState {
  env: Record<string, string | undefined>
  vowenDir: string
  primaryProvider: string | undefined
  logs: { error: string[]; log: string[] }
  spawnCalls: SpawnCall[]
  spawnHandler: (
    cmd: string,
    args: string[],
    options: unknown,
  ) => { status: number | null; stdout?: string; stderr?: string }
  readCommandCalls: Array<{ cmd: string; args: readonly string[] }>
  readCommandHandler: (cmd: string, args: readonly string[]) => Promise<string>
  inspectRunningProxyQueue: Array<{ pid: number } | undefined>
  probeServesQueue: Array<{ served: boolean; serveMs?: number }>
  verifyProxyIdentityResult: boolean
  retireProxyGracefullyResult: boolean
  proxyProcessStateHandler: (pid: number) => string | undefined
  loopbackInstallCalls: number
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.balancerServiceMocks')
const mockState: ServiceMockState = {
  env: {},
  vowenDir: tempVowenDir,
  primaryProvider: undefined,
  logs: { error: [], log: [] },
  spawnCalls: [],
  spawnHandler: () => ({ status: 1 }),
  readCommandCalls: [],
  readCommandHandler: async () => '',
  inspectRunningProxyQueue: [],
  probeServesQueue: [],
  verifyProxyIdentityResult: true,
  retireProxyGracefullyResult: true,
  proxyProcessStateHandler: () => undefined,
  loopbackInstallCalls: 0,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:service-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerServiceMocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.logs.error.push(String(msg)),
              log: msg => state.logs.log.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:service-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerServiceMocks')]
          export function spawnSync(cmd, args, options) {
            state.spawnCalls.push({ cmd, args: [...args], options })
            return state.spawnHandler(cmd, args, options)
          }
        `,
      }
    }
    if (url === 'mock:service-active-rung') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerServiceMocks')]
          export const BALANCER_PORT = 7778
          export async function inspectRunningProxy() {
            return state.inspectRunningProxyQueue.length
              ? state.inspectRunningProxyQueue.shift()
              : undefined
          }
          export async function readCommand(cmd, args) {
            state.readCommandCalls.push({ cmd, args: [...args] })
            return state.readCommandHandler(cmd, args)
          }
        `,
      }
    }
    if (url === 'mock:service-loopback-auth') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerServiceMocks')]
          export async function installTypeSafeLoopbackCapability() {
            state.loopbackInstallCalls += 1
          }
        `,
      }
    }
    if (url === 'mock:service-probe') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerServiceMocks')]
          export async function probeServes() {
            return state.probeServesQueue.length
              ? state.probeServesQueue.shift()
              : { served: true }
          }
        `,
      }
    }
    if (url === 'mock:service-drain') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerServiceMocks')]
          export function proxyProcessState(pid) {
            return state.proxyProcessStateHandler(pid)
          }
          export async function retireProxyGracefully() {
            return state.retireProxyGracefullyResult
          }
          export async function verifyProxyIdentity() {
            return state.verifyProxyIdentityResult
          }
        `,
      }
    }
    if (url === 'mock:service-settings') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerServiceMocks')]
          export const PRIMARY_PROVIDER_ENV = 'AI_BALANCER_PRIMARY_PROVIDER'
          export function balancerPrimaryProvider() {
            return state.primaryProvider
          }
        `,
      }
    }
    if (url === 'mock:service-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:service-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerServiceMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:service-paths-runtime') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.balancerServiceMocks')]
          export function getVowenDir() {
            return state.vowenDir
          }
          export function getEnvValue(key) {
            return state.env[key]
          }
        `,
      }
    }
    if (url === 'mock:service-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const BALANCER_PROXY_RELATIVE_PATH = ${JSON.stringify(PROXY_RELATIVE_PATH)}
          export const REPO_ROOT = ${JSON.stringify(tempRepoRoot)}
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/ai/balancer/service/index.mts',
      )
    ) {
      const mapping: Record<string, string> = {
        '../../../process/script-output.mts': 'mock:service-script-output',
        '../../../process/child-process.mts': 'mock:service-child-process',
        '../active-rung.mts': 'mock:service-active-rung',
        '../loopback-auth.mts': 'mock:service-loopback-auth',
        '../probe.mts': 'mock:service-probe',
        './drain.mts': 'mock:service-drain',
        '../../../balancer/settings.mts': 'mock:service-settings',
        '../../../process/is-main-module.mts': 'mock:service-is-main',
        '../../../process/main/run.mts': 'mock:service-run-main',
        '../../../paths/runtime.mts': 'mock:service-paths-runtime',
        '../../../paths.mts': 'mock:service-paths',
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
  installService,
  kickstartService,
  main,
  proxyScriptPath,
  resetServiceCache,
  reviveViaService,
  serviceIsInstalled,
  serviceIsInstalledCached,
  serviceLogDir,
  serviceOwnsProcess,
  serviceStatus,
  serviceUnitPath,
  supervisorEnv,
  uninstallService,
  waitForHealth,
  watchdogIsInstalled,
  watchdogScriptPath,
} =
  await import('../../../../../../.vowen/scripts/ai/balancer/service/index.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

let fakeNow = 1_700_000_000_000

function setupTestEnv(t: test.TestContext): void {
  fakeNow = 1_700_000_000_000
  mockState.env = {}
  mockState.vowenDir = tempVowenDir
  mockState.primaryProvider = undefined
  mockState.logs = { error: [], log: [] }
  mockState.spawnCalls = []
  mockState.spawnHandler = () => ({ status: 1 })
  mockState.readCommandCalls = []
  mockState.readCommandHandler = async () => ''
  mockState.inspectRunningProxyQueue = []
  mockState.probeServesQueue = []
  mockState.verifyProxyIdentityResult = true
  mockState.retireProxyGracefullyResult = true
  mockState.proxyProcessStateHandler = () => undefined
  mockState.loopbackInstallCalls = 0
  resetServiceCache()

  const homedirStub = mock.method(os, 'homedir', () => tempHome)
  const dateNowStub = mock.method(Date, 'now', () => fakeNow)
  const waitStub = mock.method(
    Atomics,
    'wait',
    (_typedArray: Int32Array, _index: number, _value: number, timeout = 0) => {
      fakeNow += timeout > 0 ? timeout : 1
      return 'timed-out' as const
    },
  )

  t.after(() => {
    homedirStub.mock.restore()
    dateNowStub.mock.restore()
    waitStub.mock.restore()
  })
}

test('entrypoint guard registers main with SCRIPT_META and executes callback', async t => {
  setupTestEnv(t)
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /supervises the AI balancer proxy/)
  assert.match(entry.meta.help, /refresh/)

  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
  })
  process.argv = ['node', 'service.mts', 'status']
  mockState.spawnHandler = () => ({ status: 0 })
  assert.equal(await entry.fn(), 0)
  assert.ok(mockState.logs.log.some(msg => msg.includes('installed.')))
})

test('path helpers resolve log, unit, watchdog, and proxy paths', t => {
  setupTestEnv(t)

  assert.equal(
    serviceLogDir(),
    path.join(tempVowenDir, 'logs', 'ai', 'balancer'),
  )

  assert.equal(
    serviceUnitPath('darwin'),
    path.join(tempHome, 'Library', 'LaunchAgents', `${SERVICE_LABEL}.plist`),
  )
  assert.equal(
    serviceUnitPath('linux'),
    path.join(
      tempHome,
      '.config',
      'systemd',
      'user',
      `${SERVICE_NAME}.service`,
    ),
  )
  assert.equal(
    serviceUnitPath('win32'),
    path.join(tempHome, '.vowen', 'ai-balancer', `${SERVICE_NAME}.xml`),
  )
  assert.equal(
    serviceUnitPath('darwin', {
      home: '/custom/home',
      label: 'custom.label',
      name: 'custom-name',
    }),
    path.join('/custom/home', 'Library', 'LaunchAgents', 'custom.label.plist'),
  )

  assert.equal(
    watchdogScriptPath(),
    path.join(
      tempRepoRoot,
      'scripts',
      'vowen',
      'ai',
      'balancer',
      'watchdog.mts',
    ),
  )
  assert.equal(
    watchdogScriptPath({ repoRoot: '/other/root' }),
    path.join(
      '/other/root',
      'scripts',
      'vowen',
      'ai',
      'balancer',
      'watchdog.mts',
    ),
  )

  assert.equal(
    proxyScriptPath(),
    path.join(tempRepoRoot, ...PROXY_RELATIVE_PATH.split('/')),
  )
  assert.equal(
    proxyScriptPath({ repoRoot: '/other/root' }),
    path.join('/other/root', ...PROXY_RELATIVE_PATH.split('/')),
  )
})

test('supervisorEnv builds non-secret routing config with expected precedence', t => {
  setupTestEnv(t)

  assert.deepEqual(supervisorEnv(), {})

  mockState.primaryProvider = 'openai'
  mockState.env['AI_BALANCER_UPDATE'] = 'invalid'
  mockState.env['AI_BALANCER_COPILOT_PAID'] = '0'
  assert.deepEqual(supervisorEnv(), {
    AI_BALANCER_PRIMARY_PROVIDER: 'openai',
  })

  mockState.env['AI_BALANCER_UPDATE'] = 'auto'
  mockState.env['AI_BALANCER_PRIMARY_PROVIDER'] = 'anthropic'
  mockState.env['AI_BALANCER_COPILOT_PAID'] = '1'
  mockState.env['AI_BALANCER_COPILOT_MODEL'] = 'gpt-4.1'
  assert.deepEqual(supervisorEnv(), {
    AI_BALANCER_UPDATE: 'auto',
    AI_BALANCER_PRIMARY_PROVIDER: 'anthropic',
    AI_BALANCER_COPILOT_PAID: '1',
    AI_BALANCER_COPILOT_MODEL: 'gpt-4.1',
  })

  mockState.env['AI_BALANCER_UPDATE'] = 'disable'
  assert.deepEqual(supervisorEnv({ primary: 'copilot' }), {
    AI_BALANCER_UPDATE: 'disable',
    AI_BALANCER_PRIMARY_PROVIDER: 'copilot',
    AI_BALANCER_COPILOT_PAID: '1',
    AI_BALANCER_COPILOT_MODEL: 'gpt-4.1',
  })

  mockState.env['AI_BALANCER_UPDATE'] = 'notify'
  assert.equal(supervisorEnv()['AI_BALANCER_UPDATE'], 'notify')
})

test('waitForHealth handles immediate health, retries, spawn exceptions, and budget expiry', t => {
  setupTestEnv(t)

  let calls = 0
  mockState.spawnHandler = () => {
    calls += 1
    if (calls === 1) {
      throw new Error('curl missing')
    }
    if (calls === 2) {
      return { status: null }
    }
    return { status: 0 }
  }

  assert.equal(waitForHealth(7778, { budgetMs: 2000 }), true)
  assert.equal(calls, 3)
  assert.deepEqual(mockState.spawnCalls[0], {
    cmd: 'curl',
    args: [
      '-fsS',
      '-m',
      '2',
      '-o',
      '/dev/null',
      'http://127.0.0.1:7778/health',
    ],
    options: { encoding: 'utf8' },
  })

  mockState.spawnHandler = () => ({ status: 7 })
  assert.equal(waitForHealth(7778), false)
})

test('status, installation checks, cache, uninstall, ownership, and kickstart cover all platforms', async t => {
  setupTestEnv(t)

  // Unsupported platform branches
  assert.equal(uninstallService({ platform: 'aix' }), 1)
  assert.equal(serviceStatus({ platform: 'aix' }), 1)
  assert.equal(serviceIsInstalled({ platform: 'aix' }), false)
  assert.equal(watchdogIsInstalled({ platform: 'aix' }), false)
  assert.equal(kickstartService({ platform: 'aix' }), false)
  assert.equal(await serviceOwnsProcess(1234, { platform: 'aix' }), false)

  // Status installed / not installed
  mockState.spawnHandler = () => ({ status: 0 })
  assert.equal(serviceStatus({ platform: 'darwin' }), 0)
  assert.equal(serviceStatus({ platform: 'linux' }), 0)
  assert.equal(serviceStatus({ platform: 'win32' }), 0)
  assert.equal(watchdogIsInstalled({ platform: 'linux' }), true)

  mockState.spawnHandler = () => ({ status: 1 })
  assert.equal(serviceStatus({ platform: 'linux' }), 1)
  assert.ok(mockState.logs.error.some(m => m.includes('not installed.')))

  // Uninstall across platforms including win32 /End failure short-circuit
  mockState.spawnCalls = []
  mockState.spawnHandler = () => ({ status: 0 })
  assert.equal(uninstallService({ platform: 'darwin' }), 0)
  assert.equal(uninstallService({ platform: 'linux' }), 0)
  assert.equal(uninstallService({ platform: 'win32' }), 0)
  assert.ok(
    mockState.spawnCalls.some(
      c => c.cmd === 'schtasks' && c.args[0] === '/Delete',
    ),
  )

  mockState.spawnCalls = []
  mockState.spawnHandler = () => ({ status: 1 })
  assert.equal(uninstallService({ platform: 'win32' }), 0)
  assert.equal(
    mockState.spawnCalls.some(
      c => c.cmd === 'schtasks' && c.args[0] === '/Delete',
    ),
    false,
  )

  // Service ownership checks
  mockState.readCommandHandler = async () => 'state = running\n\tpid = 4242\n'
  assert.equal(await serviceOwnsProcess(4242, { platform: 'darwin' }), true)
  assert.equal(await serviceOwnsProcess(9999, { platform: 'darwin' }), false)

  mockState.readCommandHandler = async () => '5150\n'
  assert.equal(await serviceOwnsProcess(5150, { platform: 'linux' }), true)
  assert.equal(await serviceOwnsProcess(9999, { platform: 'linux' }), false)
  mockState.readCommandHandler = async () => '  5150\n'
  assert.equal(await serviceOwnsProcess(5150, { platform: 'linux' }), false)
  assert.equal(await serviceOwnsProcess(5150, { platform: 'win32' }), false)

  // Kickstart per platform
  mockState.spawnHandler = () => ({ status: 0 })
  assert.equal(kickstartService({ platform: 'darwin' }), true)
  assert.equal(kickstartService({ platform: 'linux' }), true)
  assert.equal(kickstartService({ platform: 'win32' }), true)

  // Cached installation verdict & reviveViaService
  mockState.spawnCalls = []
  mockState.spawnHandler = () => ({ status: 1 })
  assert.equal(serviceIsInstalledCached(), false)
  assert.equal(serviceIsInstalledCached(), false)
  assert.equal(reviveViaService(), false)
  assert.equal(mockState.spawnCalls.length, 1)

  resetServiceCache()
  mockState.spawnCalls = []
  mockState.spawnHandler = () => ({ status: 0 })
  assert.equal(serviceIsInstalledCached(), true)
  assert.equal(reviveViaService(), true)

  // Cover launchdTarget when process.getuid is unavailable
  const getuidDescriptor = Object.getOwnPropertyDescriptor(process, 'getuid')
  Object.defineProperty(process, 'getuid', {
    configurable: true,
    value: undefined,
  })
  t.after(() => {
    if (getuidDescriptor) {
      Object.defineProperty(process, 'getuid', getuidDescriptor)
    }
  })
  assert.equal(serviceIsInstalled({ platform: 'darwin' }), true)
  assert.ok(
    mockState.spawnCalls.some(
      c => c.cmd === 'launchctl' && c.args[1] === `gui//${SERVICE_LABEL}`,
    ),
  )
})

test('installService rejects unsupported platform, missing proxy script, and existing install without replace', async t => {
  setupTestEnv(t)

  assert.equal(await installService({ platform: 'freebsd' }), 1)
  assert.match(mockState.logs.error.at(-1) ?? '', /no supervisor/)

  ensureDummyProxy(false)
  assert.equal(await installService({ platform: 'darwin' }), 1)
  assert.match(mockState.logs.error.at(-1) ?? '', /no proxy at/)

  ensureDummyProxy(true)
  mockState.spawnHandler = () => ({ status: 0 })
  assert.equal(await installService({ platform: 'darwin' }), 1)
  assert.match(mockState.logs.error.at(-1) ?? '', /already registered/)
})

test('installService fresh installs succeed across darwin, linux, and win32 and handle prepared failures', async t => {
  setupTestEnv(t)
  ensureDummyProxy(true)

  // 1. Darwin fresh install: bootstrap retries once before succeeding, creates unit + watchdog
  let bootstrapCalls = 0
  mockState.spawnHandler = (cmd, args) => {
    if (cmd === 'launchctl' && args[0] === 'print') {
      return { status: 1 }
    }
    if (cmd === 'launchctl' && args[0] === 'bootstrap') {
      bootstrapCalls += 1
      return { status: bootstrapCalls === 1 ? 5 : 0 }
    }
    return { status: 0 }
  }
  mockState.inspectRunningProxyQueue = [undefined, { pid: 8801 }]
  mockState.probeServesQueue = [{ served: true, serveMs: 10 }]
  mockState.readCommandHandler = async () => '  pid = 8801\n'

  assert.equal(await installService({ platform: 'darwin' }), 0)
  assert.equal(bootstrapCalls, 3) // 2 for service (1 fail + 1 ok) + 1 for watchdog
  assert.ok(existsSync(serviceUnitPath('darwin')))
  assert.ok(
    existsSync(
      serviceUnitPath('darwin', { label: WATCHDOG_LABEL, name: WATCHDOG_NAME }),
    ),
  )
  assert.match(
    readFileSync(serviceUnitPath('darwin'), 'utf8'),
    /dev\.vowen\.ai-balancer/,
  )

  // 2. Linux fresh install: watchdog activation fails with warning, still returns 0
  mockState.spawnHandler = (cmd, args) => {
    if (cmd === 'systemctl' && args[1] === 'is-enabled') {
      return { status: 1 }
    }
    if (
      cmd === 'systemctl' &&
      args[1] === 'enable' &&
      args[3] === WATCHDOG_NAME
    ) {
      return { status: 1 }
    }
    return { status: 0 }
  }
  mockState.inspectRunningProxyQueue = [undefined, { pid: 8802 }]
  mockState.probeServesQueue = [{ served: true }]
  mockState.readCommandHandler = async () => '8802\n'

  assert.equal(await installService({ platform: 'linux' }), 0)
  assert.ok(
    mockState.logs.error.some(m =>
      m.includes('watchdog unit did not register'),
    ),
  )

  // 3. Win32 fresh install with existing watchdog -> SIGCONT resumes watchdog
  mockState.spawnHandler = (cmd, args) => {
    if (
      cmd === 'schtasks' &&
      args[0] === '/Query' &&
      args[2] === SERVICE_NAME
    ) {
      return { status: 1 }
    }
    return { status: 0 }
  }
  // Note: after schtasks /Create, serviceIsInstalled({ platform: 'win32' }) is called in ownership check!
  let winCreated = false
  mockState.spawnHandler = (cmd, args) => {
    if (cmd === 'schtasks' && args[0] === '/Create') {
      winCreated = true
      return { status: 0 }
    }
    if (
      cmd === 'schtasks' &&
      args[0] === '/Query' &&
      args[2] === SERVICE_NAME
    ) {
      return { status: winCreated ? 0 : 1 }
    }
    return { status: 0 }
  }
  mockState.inspectRunningProxyQueue = [undefined, { pid: 8803 }]
  mockState.probeServesQueue = [{ served: true }]
  mockState.verifyProxyIdentityResult = true

  assert.equal(await installService({ platform: 'win32' }), 0)

  // 4. Win32 existing watchdog fails SIGCONT (/Run)
  winCreated = false
  mockState.spawnHandler = (cmd, args) => {
    if (cmd === 'schtasks' && args[0] === '/Create') {
      winCreated = true
      return { status: 0 }
    }
    if (
      cmd === 'schtasks' &&
      args[0] === '/Query' &&
      args[2] === SERVICE_NAME
    ) {
      return { status: winCreated ? 0 : 1 }
    }
    if (cmd === 'schtasks' && args[0] === '/Run' && args[2] === WATCHDOG_NAME) {
      return { status: 1 }
    }
    return { status: 0 }
  }
  mockState.inspectRunningProxyQueue = [undefined, { pid: 8803 }]
  mockState.probeServesQueue = [{ served: true }]
  assert.equal(await installService({ platform: 'win32' }), 1)
  assert.match(mockState.logs.error.at(-1) ?? '', /watchdog could not resume/)

  // 5. Prepared service failure branches
  // 5a. activation fails
  mockState.spawnHandler = (cmd, args) => {
    if (cmd === 'launchctl' && args[0] === 'print') {
      return { status: 1 }
    }
    if (cmd === 'launchctl' && args[0] === 'bootstrap') {
      return { status: 5 }
    }
    return { status: 0 }
  }
  mockState.inspectRunningProxyQueue = [undefined]
  assert.equal(await installService({ platform: 'darwin' }), 1)
  assert.match(mockState.logs.error.at(-1) ?? '', /activation failed/)

  // 5b. waitForHealth fails
  mockState.spawnHandler = (cmd, args) => {
    if (cmd === 'launchctl' && args[0] === 'print') {
      return { status: 1 }
    }
    if (cmd === 'curl') {
      return { status: 7 }
    }
    return { status: 0 }
  }
  mockState.inspectRunningProxyQueue = [undefined]
  assert.equal(await installService({ platform: 'darwin' }), 1)
  assert.match(mockState.logs.error.at(-1) ?? '', /never answered \/health/)

  // 5c. probeServes fails
  mockState.spawnHandler = (cmd, args) => {
    if (cmd === 'launchctl' && args[0] === 'print') {
      return { status: 1 }
    }
    return { status: 0 }
  }
  mockState.inspectRunningProxyQueue = [undefined]
  mockState.probeServesQueue = [{ served: false }]
  assert.equal(await installService({ platform: 'darwin' }), 1)
  assert.match(mockState.logs.error.at(-1) ?? '', /served no request/)

  // 5d. serving listener not owned
  mockState.inspectRunningProxyQueue = [undefined, { pid: 9999 }]
  mockState.probeServesQueue = [{ served: true }]
  mockState.readCommandHandler = async () => '  pid = 1111\n'
  assert.equal(await installService({ platform: 'darwin' }), 1)
  assert.match(mockState.logs.error.at(-1) ?? '', /not owned by the registered/)
})

test('installService handles incumbent replacement and watchdog pause/resume handoff', async t => {
  setupTestEnv(t)
  ensureDummyProxy(true)

  // 1. Windows incumbent: without replace -> fail; deactivate fail -> fail; deactivate ok -> install
  mockState.spawnHandler = () => ({ status: 0 })
  mockState.inspectRunningProxyQueue = [{ pid: 7001 }]
  // win32 without replace when service is NOT installed yet
  mockState.spawnHandler = (cmd, args) => {
    if (cmd === 'schtasks' && args[0] === '/Query') {
      return { status: 1 }
    }
    return { status: 0 }
  }
  assert.equal(await installService({ platform: 'win32' }), 1)
  assert.match(mockState.logs.error.at(-1) ?? '', /cannot gracefully signal/)

  mockState.inspectRunningProxyQueue = [{ pid: 7001 }]
  mockState.spawnHandler = (cmd, args) => {
    if (cmd === 'schtasks' && args[0] === '/End') {
      return { status: 1 }
    }
    return { status: 0 }
  }
  assert.equal(await installService({ platform: 'win32', replace: true }), 1)
  assert.match(mockState.logs.error.at(-1) ?? '', /Windows task could not stop/)

  mockState.inspectRunningProxyQueue = [{ pid: 7001 }, { pid: 7002 }]
  mockState.probeServesQueue = [{ served: true }]
  mockState.verifyProxyIdentityResult = true
  mockState.spawnHandler = () => ({ status: 0 })
  assert.equal(await installService({ platform: 'win32', replace: true }), 0)

  // 2. Non-windows incumbent identity mismatch
  mockState.inspectRunningProxyQueue = [{ pid: 5001 }]
  mockState.verifyProxyIdentityResult = false
  assert.equal(await installService({ platform: 'darwin', replace: true }), 1)
  assert.match(
    mockState.logs.error.at(-1) ?? '',
    /listener identity does not match/,
  )

  // 3. Watchdog SIGSTOP fails
  mockState.inspectRunningProxyQueue = [{ pid: 5001 }]
  mockState.verifyProxyIdentityResult = true
  mockState.spawnHandler = (cmd, args) => {
    if (cmd === 'launchctl' && args[0] === 'kill' && args[1] === 'SIGSTOP') {
      return { status: 1 }
    }
    return { status: 0 }
  }
  assert.equal(await installService({ platform: 'darwin', replace: true }), 1)
  assert.match(mockState.logs.error.at(-1) ?? '', /watchdog pause failed/)

  // 4. Watchdog fails to pause (bad pid on darwin, and SIGCONT resume also fails -> warns)
  mockState.inspectRunningProxyQueue = [{ pid: 5001 }]
  mockState.spawnHandler = (cmd, args) => {
    if (cmd === 'launchctl' && args[0] === 'kill' && args[1] === 'SIGCONT') {
      return { status: 1 }
    }
    return { status: 0 }
  }
  mockState.readCommandHandler = async () => 'pid = 0\n'
  assert.equal(await installService({ platform: 'darwin', replace: true }), 1)
  assert.ok(
    mockState.logs.error.some(m => m.includes('did not enter a stopped state')),
  )
  assert.ok(
    mockState.logs.error.some(m => m.includes('watchdog resume failed')),
  )

  // 5. Linux watchdog valid pid never enters 'T' state across 10 attempts -> fails
  mockState.inspectRunningProxyQueue = [{ pid: 5001 }]
  mockState.spawnHandler = () => ({ status: 0 })
  mockState.readCommandHandler = async () => '6001\n'
  mockState.proxyProcessStateHandler = () => 'S'
  assert.equal(await installService({ platform: 'linux', replace: true }), 1)
  assert.ok(
    mockState.logs.error.some(m => m.includes('did not enter a stopped state')),
  )

  // 6. Watchdog pauses, drain times out (retired === false) -> logs paused warning in finally
  mockState.inspectRunningProxyQueue = [{ pid: 5001 }]
  mockState.readCommandHandler = async () => '  pid = 6002\n'
  let stateChecks = 0
  mockState.proxyProcessStateHandler = () => {
    stateChecks += 1
    return stateChecks === 1 ? 'S' : 'T'
  }
  mockState.retireProxyGracefullyResult = false
  assert.equal(await installService({ platform: 'darwin', replace: true }), 1)
  assert.ok(
    mockState.logs.error.some(m =>
      m.includes('watchdog remains paused during incomplete proxy drain'),
    ),
  )

  // 7. Incumbent retired cleanly without watchdog installed -> full replacement succeeds
  mockState.inspectRunningProxyQueue = [{ pid: 5001 }, { pid: 5002 }]
  mockState.probeServesQueue = [{ served: true }]
  mockState.retireProxyGracefullyResult = true
  mockState.readCommandHandler = async () => '  pid = 5002\n'
  mockState.spawnHandler = (cmd, args) => {
    if (
      cmd === 'launchctl' &&
      args[0] === 'print' &&
      args[1]?.includes(WATCHDOG_LABEL)
    ) {
      return { status: 1 }
    }
    return { status: 0 }
  }
  assert.equal(await installService({ platform: 'darwin', replace: true }), 0)

  // 8. Incumbent retired cleanly WITH watchdog installed -> finally resumes watchdog via SIGCONT
  mockState.inspectRunningProxyQueue = [{ pid: 5001 }, { pid: 5003 }]
  mockState.probeServesQueue = [{ served: true }]
  mockState.readCommandHandler = async () => '  pid = 5003\n'
  mockState.spawnHandler = () => ({ status: 0 })
  assert.equal(await installService({ platform: 'darwin', replace: true }), 0)
  assert.ok(
    mockState.spawnCalls.some(
      c =>
        c.cmd === 'launchctl' &&
        c.args[0] === 'kill' &&
        c.args[1] === 'SIGCONT',
    ),
  )
})

test('main dispatches install, refresh, uninstall, status, default, and unknown actions', async t => {
  setupTestEnv(t)
  ensureDummyProxy(true)

  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
  })

  // default -> status
  process.argv = ['node', 'service.mts']
  mockState.spawnHandler = () => ({ status: 1 })
  assert.equal(await main(), 1)

  // explicit status
  process.argv = ['node', 'service.mts', 'status']
  mockState.spawnHandler = () => ({ status: 0 })
  assert.equal(await main(), 0)

  // uninstall
  process.argv = ['node', 'service.mts', 'uninstall']
  assert.equal(await main(), 0)

  // install
  process.argv = ['node', 'service.mts', 'install']
  mockState.spawnHandler = (cmd, args) => {
    if (cmd === 'launchctl' && args[0] === 'print') {
      return { status: 1 }
    }
    return { status: 0 }
  }
  mockState.inspectRunningProxyQueue = [undefined, { pid: 9001 }]
  mockState.probeServesQueue = [{ served: true }]
  mockState.readCommandHandler = async () => '  pid = 9001\n'
  assert.equal(await main(), 0)
  assert.equal(mockState.loopbackInstallCalls, 1)

  // refresh
  process.argv = ['node', 'service.mts', 'refresh']
  mockState.inspectRunningProxyQueue = [undefined, { pid: 9002 }]
  mockState.probeServesQueue = [{ served: true }]
  mockState.readCommandHandler = async () => '  pid = 9002\n'
  assert.equal(await main(), 0)
  assert.equal(mockState.loopbackInstallCalls, 2)

  // unknown action
  process.argv = ['node', 'service.mts', 'bogus']
  assert.equal(await main(), 1)
  assert.match(mockState.logs.error.at(-1) ?? '', /unknown action 'bogus'/)
})
