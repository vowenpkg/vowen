import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as TokenModule from '../../../../.vowen/scripts/setup/token.mts'

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TOKEN_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'setup/token.mts')).href
const REAL_MAIN_RUN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

interface MockState {
  bindingId: string
  configureCalls: Array<Record<string, unknown>>
  isMain: boolean
  lastRunPromise: Promise<void> | undefined
  resolveCalls: Array<Record<string, unknown>>
  resolveQueue: Array<{
    token?: string | undefined
    source?: string | undefined
    reason?: string | undefined
  }>
  scriptArgs: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.setupTokenMocks')
const mockState: MockState = {
  bindingId: 'binding-initial',
  configureCalls: [],
  isMain: true,
  lastRunPromise: undefined,
  resolveCalls: [],
  resolveQueue: [{ token: 'vowen-entry-token', source: 'managed-keychain' }],
  scriptArgs: ['--refresh'],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:setup-token-auth-setup') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupTokenMocks')]
          export async function configureVowenTokenSource(config) {
            state.configureCalls.push(config)
            return state.bindingId
          }
        `,
      }
    }
    if (url === 'mock:setup-token-auth-resolve') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupTokenMocks')]
          export async function resolveVowenApiToken(options) {
            state.resolveCalls.push(options)
            return state.resolveQueue.shift() ?? { reason: 'credential-unavailable' }
          }
        `,
      }
    }
    if (url === 'mock:setup-token-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupTokenMocks')]
          export function isMainModule() { return state.isMain }
        `,
      }
    }
    if (url === 'mock:setup-token-main-runner') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { runMainAsync } from ${JSON.stringify(REAL_MAIN_RUN_URL)}
          const state = globalThis[Symbol.for('vowen.test.setupTokenMocks')]
          export function runMain(fn, meta) {
            state.lastRunPromise = runMainAsync(fn, meta)
          }
        `,
      }
    }
    if (url === 'mock:setup-token-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupTokenMocks')]
          export function getScriptArgs() { return state.scriptArgs }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.split('?')[0] === TOKEN_URL) {
      const map: Record<string, string> = {
        '../auth/socket/setup.mts': 'mock:setup-token-auth-setup',
        '../auth/socket/token.mts': 'mock:setup-token-auth-resolve',
        '../process/is-main-module.mts': 'mock:setup-token-is-main',
        '../process/main/run.mts': 'mock:setup-token-main-runner',
        '../process/script-output.mts': 'mock:setup-token-script-output',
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
process.argv = [process.execPath, 'token.mts']
process.exitCode = undefined
const mod = (await import(TOKEN_URL)) as typeof TokenModule
await mockState.lastRunPromise
const entrypointExitCode = process.exitCode
const entrypointResolveCalls = [...mockState.resolveCalls]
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
  mockState.bindingId = 'binding-1'
  mockState.configureCalls.length = 0
  mockState.isMain = false
  mockState.lastRunPromise = undefined
  mockState.resolveCalls.length = 0
  mockState.resolveQueue.length = 0
  mockState.scriptArgs = []
}

test('parseVowenTokenSetupArguments validates empty, refresh, full source, and invalid inputs', () => {
  assert.deepEqual({ ...mod.parseVowenTokenSetupArguments([]) }, {})
  assert.deepEqual(
    { ...mod.parseVowenTokenSetupArguments(['--refresh']) },
    {
      refresh: true,
    },
  )
  assert.deepEqual(
    {
      ...mod.parseVowenTokenSetupArguments([
        '--source',
        'one-password',
        '--account',
        'acct',
        '--realm',
        'org',
        '--op-account',
        'op-acct',
        '--op-reference',
        'op://vault/item/field',
        '--refresh',
      ]),
    },
    {
      source: 'one-password',
      account: 'acct',
      realm: 'org',
      'op-account': 'op-acct',
      'op-reference': 'op://vault/item/field',
      refresh: true,
    },
  )

  for (const badArgs of [
    ['--source', 'env'],
    ['--source', 'one-password'],
    ['--account', 'acct'],
    ['--unknown'],
    ['positional'],
  ]) {
    assert.throws(
      () => mod.parseVowenTokenSetupArguments(badArgs),
      /Vowen token setup arguments are invalid/u,
    )
  }
})

test('setupVowenToken configures 1Password source and resolves token', async t => {
  resetMocks(t)
  mockState.resolveQueue.push({
    token: 'tok-from-op',
    source: 'one-password',
  })

  const res = await mod.setupVowenToken({
    args: [
      '--source',
      'one-password',
      '--account',
      'acct',
      '--realm',
      'org',
      '--op-account',
      'op-acct',
      '--op-reference',
      'op://vault/item/field',
    ],
  })

  assert.deepEqual(res, { token: 'tok-from-op', source: 'one-password' })
  assert.deepEqual(mockState.configureCalls, [
    {
      account: 'acct',
      realm: 'org',
      opAccount: 'op-acct',
      opReference: 'op://vault/item/field',
    },
  ])
  assert.deepEqual(mockState.resolveCalls, [
    {
      allowOnePassword: true,
      expectedBindingId: 'binding-1',
      refresh: false,
      env: {},
    },
  ])
})

test('setupVowenToken handles default args, keychain fallback, and failure messages', async t => {
  resetMocks(t)
  mockState.scriptArgs = []
  mockState.resolveQueue.push({
    token: 'tok-keychain',
    source: 'managed-keychain',
  })

  const defaultRes = await mod.setupVowenToken()
  assert.deepEqual(defaultRes, {
    token: 'tok-keychain',
    source: 'managed-keychain',
  })
  assert.deepEqual(mockState.resolveCalls, [
    {
      allowOnePassword: true,
      expectedBindingId: undefined,
      refresh: false,
    },
  ])

  for (const reason of [
    'keychain-read-failed',
    'keychain-readback-failed',
    'keychain-write-failed',
  ]) {
    mockState.resolveCalls.length = 0
    mockState.resolveQueue.length = 0
    mockState.resolveQueue.push(
      { reason },
      { token: 'tok-fallback', source: 'one-password' },
    )
    const fallbackRes = await mod.setupVowenToken({
      args: ['--refresh'],
      allowKeychainReadFallback: true,
    })
    assert.deepEqual(fallbackRes, {
      token: 'tok-fallback',
      source: 'one-password',
    })
    assert.equal(mockState.resolveCalls.length, 2)
    assert.equal(mockState.resolveCalls[1]?.['allowKeychain'], false)
  }

  mockState.resolveCalls.length = 0
  mockState.resolveQueue.length = 0
  mockState.resolveQueue.push({ reason: 'one-password-auth-pending' })
  await assert.rejects(
    () => mod.setupVowenToken({ args: [] }),
    /approve the pending 1Password request/u,
  )

  mockState.resolveQueue.length = 0
  mockState.resolveQueue.push({})
  await assert.rejects(
    () => mod.setupVowenToken({ args: [] }),
    /Saw credential-unavailable\. Fix: unlock the Keychain/u,
  )
})

test('main returns structured result and entrypoint guard invoked runMain', async t => {
  resetMocks(t)
  mockState.resolveQueue.push({ token: 'tok-main', source: 'secret-manager' })

  const result = await mod.main()
  assert.deepEqual(result, {
    __proto__: null,
    data: { source: 'secret-manager' },
    exitCode: 0,
  })

  assert.equal(entrypointExitCode, 0)
  assert.deepEqual(entrypointResolveCalls, [
    {
      allowOnePassword: true,
      expectedBindingId: undefined,
      refresh: true,
      env: {},
    },
  ])
  assert.equal(mod.SCRIPT_META.json, 'result')
})
