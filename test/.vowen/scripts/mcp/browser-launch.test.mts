import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface BrowserLaunchMockState {
  errors: string[]
  scriptArgs: string[]
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{ code: number | null }>
  stdioArg: unknown
}

const MOCK_KEY = Symbol.for('vowen.test.mcpBrowserLaunchMocks')
const mockState: BrowserLaunchMockState = {
  errors: [],
  scriptArgs: [],
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0 }),
  stdioArg: 'inherit',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:browser-launch-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpBrowserLaunchMocks')]
          const logger = {
            error: message => state.errors.push(message),
          }
          export function getDefaultLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:browser-launch-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpBrowserLaunchMocks')]
          export function spawn(command, args, options) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:browser-launch-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpBrowserLaunchMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
          export function scriptStdio() {
            return state.stdioArg
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/mcp/browser-launch.mts')) {
      if (specifier === '../logger/default.mts') {
        return { shortCircuit: true, url: 'mock:browser-launch-logger' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:browser-launch-child-process' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:browser-launch-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { launchBrowserMcp } =
  await import('../../../../.vowen/scripts/mcp/browser-launch.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.errors.length = 0
  mockState.scriptArgs = []
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async () => ({ code: 0 })
  mockState.stdioArg = 'inherit'
}

const sampleConfig = {
  args: ['--stdio'],
  command: '/repo/node_modules/.bin/chrome-devtools-mcp',
  name: 'chrome',
  title: 'Chrome DevTools',
} as const

test('launchBrowserMcp spawns server with node on PATH and returns exit code or 0 fallback', async () => {
  resetMocks()
  mockState.stdioArg = ['inherit', 2, 'inherit']
  mockState.spawnHandler = async () => ({ code: 0 })
  assert.equal(await launchBrowserMcp(sampleConfig), 0)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]?.command, sampleConfig.command)
  assert.deepEqual(mockState.spawnCalls[0]?.args, ['--stdio'])
  assert.deepEqual(mockState.spawnCalls[0]?.options['stdio'], [
    'inherit',
    2,
    'inherit',
  ])
  const env = mockState.spawnCalls[0]?.options['env'] as NodeJS.ProcessEnv
  assert.ok(env['PATH']?.startsWith(path.dirname(process.execPath)))
  assert.equal(mockState.errors.length, 0)

  resetMocks()
  mockState.spawnHandler = async () => ({ code: 7 })
  assert.equal(await launchBrowserMcp(sampleConfig), 7)

  resetMocks()
  mockState.spawnHandler = async () => ({ code: null })
  assert.equal(await launchBrowserMcp(sampleConfig), 0)
})

test('launchBrowserMcp logs actionable error and returns 1 on forwarded args or spawn rejection', async () => {
  resetMocks()
  mockState.scriptArgs = ['--extra']
  assert.equal(await launchBrowserMcp(sampleConfig), 1)
  assert.equal(mockState.spawnCalls.length, 0)
  assert.equal(mockState.errors.length, 1)
  assert.match(
    mockState.errors[0] ?? '',
    /mcp\/chrome: could not start the Chrome DevTools MCP server\./,
  )
  assert.match(mockState.errors[0] ?? '', /Where: \/repo\/node_modules\/\.bin/)

  resetMocks()
  mockState.spawnHandler = async () => {
    throw new Error('ENOENT')
  }
  assert.equal(await launchBrowserMcp(sampleConfig), 1)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.errors.length, 1)
  assert.match(
    mockState.errors[0] ?? '',
    /Fix:\s+run `pnpm install` from the repo root to place the shim\./,
  )
})
