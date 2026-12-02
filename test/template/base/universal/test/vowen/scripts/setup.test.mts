import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface NockMock {
  cleanAllCalls: number
  disableNetConnectCalls: number
  enableNetConnectArgs: Array<RegExp | undefined>
}

interface SetupMockState {
  afterAllCallbacks: Array<() => unknown>
  afterEachCallbacks: Array<() => unknown>
  beforeAllCallbacks: Array<() => unknown>
  extendedMatchers: Record<string, (...args: unknown[]) => unknown>
  isolateGitEnvCalls: unknown[]
  isolateHomeEnvCalls: number
  nockLoaded: boolean
  nockMock: NockMock
  prepareCoverageEnvCalls: unknown[]
  toContainPathCalls: Array<{ expected: string; received: unknown }>
}

const MOCK_KEY = Symbol.for('vowen.test.vowenVitestSetupMocks')

const mockState: SetupMockState = {
  afterAllCallbacks: [],
  afterEachCallbacks: [],
  beforeAllCallbacks: [],
  extendedMatchers: {},
  isolateGitEnvCalls: [],
  isolateHomeEnvCalls: 0,
  nockLoaded: true,
  nockMock: {
    cleanAllCalls: 0,
    disableNetConnectCalls: 0,
    enableNetConnectArgs: [],
  },
  prepareCoverageEnvCalls: [],
  toContainPathCalls: [],
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../template/base/universal/test/vowen/scripts/setup.mts',
      import.meta.url,
    ),
  ),
).href

const NETWORK_PRELOAD_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../template/base/universal/test/vowen/_shared/lib/network-preload.mts',
      import.meta.url,
    ),
  ),
).href

let hooksRegistered = false

function ensureHooks(): void {
  if (hooksRegistered) {
    return
  }
  hooksRegistered = true
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === TARGET_URL) {
        if (specifier === '../_shared/lib/network-preload.mjs') {
          return { shortCircuit: true, url: 'mock:setup-network-preload' }
        }
        if (specifier === 'node:module') {
          return { shortCircuit: true, url: 'mock:setup-node-module' }
        }
        if (specifier === 'vitest') {
          return { shortCircuit: true, url: 'mock:setup-vitest' }
        }
        if (specifier === '../../../.git-hooks/_shared/isolate-git-env.mts') {
          return { shortCircuit: true, url: 'mock:setup-isolate-git-env' }
        }
        if (specifier === '../_shared/lib/coverage-env.mts') {
          return { shortCircuit: true, url: 'mock:setup-coverage-env' }
        }
        if (specifier === '../_shared/lib/isolate-home-env.mts') {
          return { shortCircuit: true, url: 'mock:setup-isolate-home-env' }
        }
        if (specifier === '../_shared/lib/matchers.mts') {
          return { shortCircuit: true, url: 'mock:setup-matchers' }
        }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url === 'mock:setup-network-preload') {
        return {
          format: 'module',
          shortCircuit: true,
          source: 'export {}',
        }
      }
      if (url === 'mock:setup-node-module') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            const state = globalThis[Symbol.for('vowen.test.vowenVitestSetupMocks')]
            const nockPath = '/virtual/node_modules/nock/index.js'
            const nockExports = {
              disableNetConnect() {
                state.nockMock.disableNetConnectCalls += 1
              },
              enableNetConnect(matcher) {
                state.nockMock.enableNetConnectArgs.push(matcher)
              },
              cleanAll() {
                state.nockMock.cleanAllCalls += 1
              },
            }
            export function createRequire() {
              const cache = {}
              Object.defineProperty(cache, nockPath, {
                enumerable: true,
                get() {
                  return state.nockLoaded ? { exports: nockExports } : undefined
                },
              })
              const req = () => ({})
              req.resolve = id => {
                if (id === 'nock') return nockPath
                throw new Error('Unexpected resolve: ' + id)
              }
              req.cache = cache
              return req
            }
          `,
        }
      }
      if (url === 'mock:setup-vitest') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            const state = globalThis[Symbol.for('vowen.test.vowenVitestSetupMocks')]
            export function beforeAll(fn) {
              state.beforeAllCallbacks.push(fn)
            }
            export function afterEach(fn) {
              state.afterEachCallbacks.push(fn)
            }
            export function afterAll(fn) {
              state.afterAllCallbacks.push(fn)
            }
            export function expect() {
              return {}
            }
            expect.extend = matchers => {
              Object.assign(state.extendedMatchers, matchers)
            }
          `,
        }
      }
      if (url === 'mock:setup-isolate-git-env') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            const state = globalThis[Symbol.for('vowen.test.vowenVitestSetupMocks')]
            export function isolateGitEnv(opts) {
              state.isolateGitEnvCalls.push(opts)
            }
          `,
        }
      }
      if (url === 'mock:setup-coverage-env') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            const state = globalThis[Symbol.for('vowen.test.vowenVitestSetupMocks')]
            export function prepareSubprocessCoverageEnv(env) {
              state.prepareCoverageEnvCalls.push(env)
            }
          `,
        }
      }
      if (url === 'mock:setup-isolate-home-env') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            const state = globalThis[Symbol.for('vowen.test.vowenVitestSetupMocks')]
            export function isolateHomeEnv() {
              state.isolateHomeEnvCalls += 1
            }
          `,
        }
      }
      if (url === 'mock:setup-matchers') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            const state = globalThis[Symbol.for('vowen.test.vowenVitestSetupMocks')]
            export function toContainPathResult(received, expected) {
              state.toContainPathCalls.push({ received, expected })
              return { pass: true, message: () => 'ok' }
            }
          `,
        }
      }
      return nextLoad(url, context)
    },
  })
}

test('configures isolation, env, nock lifecycle hooks, and toContainPath matcher', async t => {
  ensureHooks()

  const hadSummary = 'GITHUB_STEP_SUMMARY' in process.env
  const prevSummary = process.env['GITHUB_STEP_SUMMARY']
  const hadNodeOptions = 'NODE_OPTIONS' in process.env
  const prevNodeOptions = process.env['NODE_OPTIONS']
  t.after(() => {
    if (hadSummary) {
      process.env['GITHUB_STEP_SUMMARY'] = prevSummary
    } else {
      delete process.env['GITHUB_STEP_SUMMARY']
    }
    if (hadNodeOptions) {
      process.env['NODE_OPTIONS'] = prevNodeOptions
    } else {
      delete process.env['NODE_OPTIONS']
    }
  })

  process.env['GITHUB_STEP_SUMMARY'] = '/tmp/step-summary.md'
  delete process.env['NODE_OPTIONS']

  await import(TARGET_URL)

  assert.deepEqual(mockState.isolateGitEnvCalls, [{ pinConfigToNull: true }])
  assert.equal(mockState.isolateHomeEnvCalls, 1)
  assert.equal(mockState.prepareCoverageEnvCalls.length, 1)
  assert.equal(mockState.prepareCoverageEnvCalls[0], process.env)
  assert.equal('GITHUB_STEP_SUMMARY' in process.env, false)
  assert.equal(process.env['NODE_OPTIONS'], `--import=${NETWORK_PRELOAD_URL}`)

  mockState.beforeAllCallbacks[0]!()
  assert.equal(mockState.nockMock.disableNetConnectCalls, 1)
  assert.equal(mockState.nockMock.enableNetConnectArgs.length, 1)
  const allowPattern = mockState.nockMock.enableNetConnectArgs[0]
  assert.ok(allowPattern instanceof RegExp)
  assert.equal(allowPattern.test('127.0.0.1:8080'), true)
  assert.equal(allowPattern.test('[::1]:8080'), true)
  assert.equal(allowPattern.test('localhost'), true)
  assert.equal(allowPattern.test('example.com'), false)

  mockState.afterEachCallbacks[0]!()
  assert.equal(mockState.nockMock.cleanAllCalls, 1)

  mockState.afterAllCallbacks[0]!()
  assert.equal(mockState.nockMock.enableNetConnectArgs.length, 2)
  assert.equal(mockState.nockMock.enableNetConnectArgs[1], undefined)

  mockState.nockLoaded = false
  mockState.beforeAllCallbacks[0]!()
  mockState.afterEachCallbacks[0]!()
  mockState.afterAllCallbacks[0]!()
  assert.equal(mockState.nockMock.disableNetConnectCalls, 1)
  assert.equal(mockState.nockMock.cleanAllCalls, 1)
  assert.equal(mockState.nockMock.enableNetConnectArgs.length, 2)

  const matcher = mockState.extendedMatchers['toContainPath']!
  const result = matcher('/repo/test/file.mts', 'test/file.mts')
  assert.deepEqual(mockState.toContainPathCalls, [
    { expected: 'test/file.mts', received: '/repo/test/file.mts' },
  ])
  assert.equal((result as { pass: boolean }).pass, true)
})

test('appends to existing NODE_OPTIONS without duplicating network preload', () => {
  const childScript = `
    import { registerHooks } from 'node:module'
    const targetUrl = ${JSON.stringify(TARGET_URL)}
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (context.parentURL === targetUrl) {
          if (specifier === '../_shared/lib/network-preload.mjs') return { shortCircuit: true, url: 'mock:np' }
          if (specifier === 'node:module') return { shortCircuit: true, url: 'mock:nm' }
          if (specifier === 'vitest') return { shortCircuit: true, url: 'mock:vt' }
          if (specifier === '../../../.git-hooks/_shared/isolate-git-env.mts') return { shortCircuit: true, url: 'mock:ig' }
          if (specifier === '../_shared/lib/coverage-env.mts') return { shortCircuit: true, url: 'mock:ce' }
          if (specifier === '../_shared/lib/isolate-home-env.mts') return { shortCircuit: true, url: 'mock:ih' }
          if (specifier === '../_shared/lib/matchers.mts') return { shortCircuit: true, url: 'mock:mt' }
        }
        return nextResolve(specifier, context)
      },
      load(url, context, nextLoad) {
        if (url === 'mock:np') return { format: 'module', shortCircuit: true, source: 'export {}' }
        if (url === 'mock:nm') return { format: 'module', shortCircuit: true, source: 'export function createRequire() { const r = () => ({}); r.resolve = () => "nock"; r.cache = {}; return r }' }
        if (url === 'mock:vt') return { format: 'module', shortCircuit: true, source: 'export function beforeAll(){} export function afterEach(){} export function afterAll(){} export function expect(){} expect.extend = () => {}' }
        if (url === 'mock:ig') return { format: 'module', shortCircuit: true, source: 'export function isolateGitEnv(){}' }
        if (url === 'mock:ce') return { format: 'module', shortCircuit: true, source: 'export function prepareSubprocessCoverageEnv(){}' }
        if (url === 'mock:ih') return { format: 'module', shortCircuit: true, source: 'export function isolateHomeEnv(){}' }
        if (url === 'mock:mt') return { format: 'module', shortCircuit: true, source: 'export function toContainPathResult(){ return { pass: true, message: () => "" } }' }
        return nextLoad(url, context)
      },
    })
    if (process.env.TEST_NODE_OPTIONS !== undefined) {
      process.env.NODE_OPTIONS = process.env.TEST_NODE_OPTIONS
    }
    await import(targetUrl)
    process.stdout.write(process.env.NODE_OPTIONS || '')
  `

  const cleanEnv = { ...process.env }
  delete cleanEnv['NODE_V8_COVERAGE']
  delete cleanEnv['NODE_OPTIONS']

  const appended = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', childScript],
    {
      encoding: 'utf8',
      env: { ...cleanEnv, TEST_NODE_OPTIONS: '--no-warnings' },
    },
  )
  assert.equal(appended.status, 0, appended.stderr)
  assert.equal(appended.stdout, `--no-warnings --import=${NETWORK_PRELOAD_URL}`)

  const preloaded = `--no-warnings --import=${NETWORK_PRELOAD_URL}`
  const preserved = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', childScript],
    {
      encoding: 'utf8',
      env: { ...cleanEnv, TEST_NODE_OPTIONS: preloaded },
    },
  )
  assert.equal(preserved.status, 0, preserved.stderr)
  assert.equal(preserved.stdout, preloaded)
})
