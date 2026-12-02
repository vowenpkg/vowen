import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TOOLS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'setup/security/tools.mts'),
).href
const REAL_MAIN_RUN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

interface InstallerResults {
  agentshield: boolean
  jactionlint: boolean
  opengrep: boolean
  skillspector: boolean
  trivy: boolean
  trufflehog: boolean
  uv: boolean
  zizmor: boolean
}

interface MockState {
  installers: InstallerResults
  lastFn: (() => Promise<void>) | undefined
  lastMeta: ScriptMeta | undefined
  lastRunPromise: Promise<void> | undefined
  logs: Array<{ level: string; message: string }>
  nativeHostCalls: Array<Record<string, unknown>>
  nativeHostThrows: boolean
  runMainAsync:
    | ((fn: () => Promise<void>, meta: ScriptMeta) => Promise<void>)
    | undefined
  sparkleCalls: number
}

const MOCK_KEY = Symbol.for('vowen.test.securityToolsMocks')
const mockState: MockState = {
  installers: {
    agentshield: true,
    jactionlint: true,
    opengrep: true,
    skillspector: true,
    trivy: true,
    trufflehog: true,
    uv: true,
    zizmor: true,
  },
  lastFn: undefined,
  lastMeta: undefined,
  lastRunPromise: undefined,
  logs: [],
  nativeHostCalls: [],
  nativeHostThrows: false,
  runMainAsync: undefined,
  sparkleCalls: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:security-tools-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.securityToolsMocks')]
          export function getScriptLogger() {
            return {
              info: m => state.logs.push({ level: 'info', message: String(m) }),
              log: m => state.logs.push({ level: 'log', message: String(m) }),
              warn: m => state.logs.push({ level: 'warn', message: String(m) }),
              error: m => state.logs.push({ level: 'error', message: String(m) }),
              fail: m => state.logs.push({ level: 'fail', message: String(m) }),
            }
          }
        `,
      }
    }
    if (url === 'mock:security-tools-main-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { runMainAsync } from ${JSON.stringify(REAL_MAIN_RUN_URL)}
          const state = globalThis[Symbol.for('vowen.test.securityToolsMocks')]
          state.runMainAsync = runMainAsync
          export function runMain(fn, meta) {
            state.lastFn = fn
            state.lastMeta = meta
            state.lastRunPromise = runMainAsync(fn, meta)
          }
        `,
      }
    }
    if (url === 'mock:security-tools-operator-prompts') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.securityToolsMocks')]
          export function disableSparkleAutoUpdate() {
            state.sparkleCalls += 1
          }
        `,
      }
    }
    if (url === 'mock:security-tools-installers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.securityToolsMocks')]
          export async function setupAgentShield() { return state.installers.agentshield }
          export async function setupUv() { return state.installers.uv }
          export async function setupSkillSpector() { return state.installers.skillspector }
          export async function setupJactionlint() { return state.installers.jactionlint }
          export async function setupZizmor() { return state.installers.zizmor }
          export async function setupTrufflehog() { return state.installers.trufflehog }
          export async function setupTrivy() { return state.installers.trivy }
          export async function setupOpengrep() { return state.installers.opengrep }
        `,
      }
    }
    if (url === 'mock:security-tools-native-messaging') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.securityToolsMocks')]
          export function installNativeHost(opts) {
            if (state.nativeHostThrows) {
              throw new Error('native host unavailable')
            }
            state.nativeHostCalls.push(opts)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.split('?')[0] === TOOLS_URL) {
      const map: Record<string, string> = {
        '../../process/script-output.mts': 'mock:security-tools-script-output',
        '../../process/main/run.mts': 'mock:security-tools-main-run',
        './lib/operator-prompts.mts': 'mock:security-tools-operator-prompts',
        './lib/installers.mts': 'mock:security-tools-installers',
        '../../native-messaging/install.mts':
          'mock:security-tools-native-messaging',
      }
      if (specifier in map) {
        return { shortCircuit: true, url: map[specifier]! }
      }
    }
    return nextResolve(specifier, context)
  },
})

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(t: test.TestContext): void {
  const prevExitCode = process.exitCode
  const prevArgv = process.argv
  t.after(() => {
    process.exitCode = prevExitCode
    process.argv = prevArgv
  })
  process.exitCode = undefined
  process.argv = [process.execPath, 'tools.mts']
  mockState.installers = {
    agentshield: true,
    jactionlint: true,
    opengrep: true,
    skillspector: true,
    trivy: true,
    trufflehog: true,
    uv: true,
    zizmor: true,
  }
  mockState.lastRunPromise = undefined
  mockState.logs.length = 0
  mockState.nativeHostCalls.length = 0
  mockState.nativeHostThrows = false
  mockState.sparkleCalls = 0
}

async function runToolsEntry(): Promise<void> {
  if (!mockState.lastFn) {
    await import(TOOLS_URL)
    assert.ok(mockState.lastRunPromise)
    await mockState.lastRunPromise
    return
  }
  assert.ok(mockState.runMainAsync)
  assert.ok(mockState.lastMeta)
  await mockState.runMainAsync(mockState.lastFn, mockState.lastMeta)
}

test('tools.mts installs all security tools, native host, and exits 0 when all succeed', async t => {
  resetMocks(t)

  await runToolsEntry()

  assert.equal(mockState.sparkleCalls, 1)
  assert.deepEqual(mockState.nativeHostCalls, [{ allowedOrigins: ['*'] }])
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.lastMeta?.json, 'result')

  const logMessages = mockState.logs.map(l => l.message)
  assert.ok(logMessages.includes('=== Summary ==='))
  assert.ok(logMessages.includes('AgentShield:  ready'))
  assert.ok(logMessages.includes('Native host:  ready'))
  assert.ok(logMessages.includes('Zizmor:       ready'))
  assert.equal(
    mockState.logs.some(
      l => l.level === 'warn' && l.message.includes('Some tools not available'),
    ),
    false,
  )
})

test('tools.mts prints FAILED/NOT AVAILABLE, ignores native host errors, and sets exitCode 1', async t => {
  resetMocks(t)
  mockState.installers = {
    agentshield: false,
    jactionlint: false,
    opengrep: false,
    skillspector: false,
    trivy: false,
    trufflehog: false,
    uv: false,
    zizmor: false,
  }
  mockState.nativeHostThrows = true

  await runToolsEntry()

  assert.equal(process.exitCode, 1)
  const logMessages = mockState.logs.map(l => l.message)
  assert.ok(logMessages.includes('AgentShield:  NOT AVAILABLE'))
  assert.ok(logMessages.includes('jactionlint:  FAILED'))
  assert.ok(logMessages.includes('OpenGrep:     FAILED'))
  assert.ok(logMessages.includes('SkillSpector: FAILED'))
  assert.ok(logMessages.includes('Trivy:        FAILED'))
  assert.ok(logMessages.includes('TruffleHog:   FAILED'))
  assert.ok(logMessages.includes('uv:           FAILED'))
  assert.ok(logMessages.includes('Zizmor:       FAILED'))
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message === 'Some tools not available. See above.',
    ),
  )
})

test('tools.mts evaluates all required tools when only zizmor fails', async t => {
  resetMocks(t)
  mockState.installers.zizmor = false

  await runToolsEntry()

  assert.equal(process.exitCode, 1)
  const logMessages = mockState.logs.map(l => l.message)
  assert.ok(logMessages.includes('AgentShield:  ready'))
  assert.ok(logMessages.includes('Zizmor:       FAILED'))
})
