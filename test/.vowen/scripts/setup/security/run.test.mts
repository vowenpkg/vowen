import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as RunModule from '../../../../.vowen/scripts/setup/security/run.mts'

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const RUN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'setup/security/run.mts'),
).href
const REAL_MAIN_RUN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

interface MockState {
  isMain: boolean
  lastRunPromise: Promise<void> | undefined
  logs: Array<{ level: string; message: string }>
  safeEnv: NodeJS.ProcessEnv | undefined
  scriptArgs: string[]
  spawnCalls: Array<{
    command: string
    args: readonly string[]
    options: Record<string, unknown>
  }>
  spawnStatus: number
  tokenCalls: Array<Record<string, unknown>>
  tokenValue: string
}

const MOCK_KEY = Symbol.for('vowen.test.securityRunMocks')
const mockState: MockState = {
  isMain: true,
  lastRunPromise: undefined,
  logs: [],
  safeEnv: { PATH: '/usr/bin' },
  scriptArgs: ['--refresh'],
  spawnCalls: [],
  spawnStatus: 0,
  tokenCalls: [],
  tokenValue: 'tok-123',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:security-run-safe-env') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.securityRunMocks')]
          export function safeProcessEnv() { return state.safeEnv }
        `,
      }
    }
    if (url === 'mock:security-run-token') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.securityRunMocks')]
          export async function setupVowenToken(options) {
            state.tokenCalls.push(options)
            return { token: state.tokenValue }
          }
        `,
      }
    }
    if (url === 'mock:security-run-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.securityRunMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return { status: state.spawnStatus }
          }
        `,
      }
    }
    if (url === 'mock:security-run-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.securityRunMocks')]
          export function isMainModule() { return state.isMain }
        `,
      }
    }
    if (url === 'mock:security-run-main-runner') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { runMainAsync } from ${JSON.stringify(REAL_MAIN_RUN_URL)}
          const state = globalThis[Symbol.for('vowen.test.securityRunMocks')]
          export function runMain(fn, meta) {
            state.lastRunPromise = runMainAsync(fn, meta)
          }
        `,
      }
    }
    if (url === 'mock:security-run-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.securityRunMocks')]
          export function getScriptArgs() { return state.scriptArgs }
          export function scriptStdio(stdio) { return stdio }
          export function getScriptLogger() {
            return {
              info: m => state.logs.push({ level: 'info', message: String(m) }),
              log: m => state.logs.push({ level: 'log', message: String(m) }),
              warn: m => state.logs.push({ level: 'warn', message: String(m) }),
              error: m => state.logs.push({ level: 'error', message: String(m) }),
              fail: m => state.logs.push({ level: 'fail', message: String(m) }),
              success: m => state.logs.push({ level: 'success', message: String(m) }),
              group: m => state.logs.push({ level: 'group', message: String(m) }),
              groupEnd: () => state.logs.push({ level: 'groupEnd', message: '' }),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.split('?')[0] === RUN_URL) {
      const map: Record<string, string> = {
        '../../process/safe-env.mts': 'mock:security-run-safe-env',
        '../token.mts': 'mock:security-run-token',
        './lib/child-process.mts': 'mock:security-run-child-process',
        '../../process/is-main-module.mts': 'mock:security-run-is-main',
        '../../process/main/run.mts': 'mock:security-run-main-runner',
        '../../process/script-output.mts': 'mock:security-run-script-output',
      }
      if (specifier in map) {
        return { shortCircuit: true, url: map[specifier]! }
      }
    }
    return nextResolve(specifier, context)
  },
})

const prevArgvAtLoad = process.argv
const prevExitCodeAtLoad = process.exitCode
process.argv = [process.execPath, 'run.mts']
process.exitCode = undefined
const mod = (await import(RUN_URL)) as typeof RunModule
await mockState.lastRunPromise
const entrypointExitCode = process.exitCode
const entrypointTokenCalls = [...mockState.tokenCalls]
process.argv = prevArgvAtLoad
process.exitCode = prevExitCodeAtLoad

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(t: test.TestContext): void {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  process.exitCode = undefined
  mockState.isMain = false
  mockState.lastRunPromise = undefined
  mockState.logs.length = 0
  mockState.safeEnv = { PATH: '/usr/bin' }
  mockState.scriptArgs = ['--refresh']
  mockState.spawnCalls.length = 0
  mockState.spawnStatus = 0
  mockState.tokenCalls.length = 0
  mockState.tokenValue = 'tok-123'
}

test('run invokes pnpm or node directly depending on VOWEN_PURL_GUARD_ACTIVE_PNPM', t => {
  resetMocks(t)

  // Default env (safeProcessEnv returns undefined -> falls back to {})
  mockState.safeEnv = undefined
  assert.equal(mod.run('/tmp/tools.mts', 'setup:security-tools'), true)
  assert.equal(mockState.spawnCalls[0]?.command, 'pnpm')
  assert.deepEqual(mockState.spawnCalls[0]?.args, [
    'run',
    'setup:security-tools',
  ])

  // Already wrapped under purl proxy -> invokes node directly
  mockState.spawnStatus = 1
  assert.equal(
    mod.run('/tmp/tools.mts', 'setup:security-tools', {
      VOWEN_PURL_GUARD_ACTIVE_PNPM: '1',
    }),
    false,
  )
  assert.equal(mockState.spawnCalls[1]?.command, process.execPath)
  assert.deepEqual(mockState.spawnCalls[1]?.args, [
    '--experimental-strip-types',
    '/tmp/tools.mts',
  ])
})

test('main passes resolved token to setup child and succeeds when all steps pass', async t => {
  resetMocks(t)
  await mod.main({ args: ['--custom'] })

  assert.deepEqual(mockState.tokenCalls, [
    { args: ['--custom'], allowKeychainReadFallback: true },
  ])
  assert.equal(mockState.spawnCalls.length, 1)
  const spawnEnv = mockState.spawnCalls[0]?.options['env'] as Record<
    string,
    string
  >
  assert.equal(spawnEnv['SOCKET_API_KEY'], 'tok-123')
  assert.equal(spawnEnv['SOCKET_API_TOKEN'], 'tok-123')
  assert.ok(
    mockState.logs.some(l => l.level === 'success' && l.message === 'token'),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'success' && l.message === 'security-tools',
    ),
  )
  assert.equal(process.exitCode, undefined)
})

test('main logs failure and sets exitCode 1 when a step fails', async t => {
  resetMocks(t)
  mockState.spawnStatus = 1

  await mod.main()

  assert.deepEqual(mockState.tokenCalls, [
    { args: ['--refresh'], allowKeychainReadFallback: true },
  ])
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message === 'security-tools',
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message === 'Some security setup steps failed — see above.',
    ),
  )
  assert.equal(process.exitCode, 1)
})

test('entrypoint guard ran main via runMain when isMainModule returned true', () => {
  assert.deepEqual(entrypointTokenCalls, [
    { args: ['--refresh'], allowKeychainReadFallback: true },
  ])
  assert.equal(entrypointExitCode, 0)
  assert.equal(mod.SCRIPT_META.json, 'result')
})
