import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface SpawnCall {
  args: string[]
  command: string
  options: Record<string, unknown>
}

interface FnoxStoreMockState {
  env: Record<string, string | undefined> | undefined
  executable: string
  spawnCalls: SpawnCall[]
  spawnResult: (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => {
    error?: Error | undefined
    status: number | null
    stdout?: string | null | undefined
  }
}

const MOCK_KEY = Symbol.for('vowen.auth.fnox-store.test.mocks')
const mockState: FnoxStoreMockState = {
  env: { HOME: '/tmp/test-home' },
  executable: '/tmp/bin/fnox',
  spawnCalls: [],
  spawnResult: () => ({ status: 0, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'auth/fnox-store.mts'),
).href

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_QUERY = '?fnox-store-mock=1'

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('process/safe-env.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.auth.fnox-store.test.mocks')]
export function safeProcessEnv() {
  return state.env
}
`,
  ],
  [
    `${scriptUrl('process/child-process.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.auth.fnox-store.test.mocks')]
export function spawnSync(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args: [...args], options })
  return state.spawnResult(command, args, options)
}
`,
  ],
  [
    `${scriptUrl('auth/gh/fnox.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.auth.fnox-store.test.mocks')]
export function resolveFnoxExecutable() {
  return state.executable
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const wrapperSource = WRAPPER_SOURCES.get(url)
    if (wrapperSource !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source: wrapperSource,
      }
    }
    return nextLoad(url, context)
  },
})

const fnoxStore = await import('../../../../.vowen/scripts/auth/fnox-store.mts')

const VALID_BINDING_ID = 'a'.repeat(40)
const VALID_BINDING_ID_64 = '0123456789abcdef'.repeat(4)

test.beforeEach(() => {
  mockState.env = { HOME: '/tmp/test-home' }
  mockState.executable = '/tmp/bin/fnox'
  mockState.spawnCalls.length = 0
  mockState.spawnResult = () => ({ status: 0, stdout: '' })
})

test('readFnoxCredential cleans GH env, resolves config path, and handles outcomes', () => {
  mockState.env = {
    FNOX_CONFIG_DIR: '/tmp/fnox-dir',
    GH_ENTERPRISE_TOKEN: 'secret-1',
    GH_TOKEN: 'secret-2',
    GITHUB_ENTERPRISE_TOKEN: 'secret-3',
    GITHUB_TOKEN: 'secret-4',
    PATH: '/usr/bin',
  }
  mockState.spawnResult = () => ({ status: 0, stdout: '  my-secret  \n' })

  assert.equal(fnoxStore.readFnoxCredential(VALID_BINDING_ID), 'my-secret')
  assert.equal(mockState.spawnCalls.length, 1)
  const call = mockState.spawnCalls[0]!
  assert.equal(call.command, '/tmp/bin/fnox')
  assert.deepEqual(call.args, [
    '--config',
    path.join('/tmp/fnox-dir', 'config.toml'),
    'get',
    `VOWEN_CREDENTIAL_${VALID_BINDING_ID.toUpperCase()}`,
  ])
  const passedEnv = call.options['env'] as Record<string, string | undefined>
  assert.equal(passedEnv['GH_TOKEN'], undefined)
  assert.equal(passedEnv['GITHUB_TOKEN'], undefined)
  assert.equal(passedEnv['GH_ENTERPRISE_TOKEN'], undefined)
  assert.equal(passedEnv['GITHUB_ENTERPRISE_TOKEN'], undefined)
  assert.equal(passedEnv['PATH'], '/usr/bin')

  // Undefined safeProcessEnv falls back to os.homedir().
  mockState.env = undefined
  mockState.spawnCalls.length = 0
  mockState.spawnResult = () => ({ status: 0, stdout: '   \n' })
  assert.equal(fnoxStore.readFnoxCredential(VALID_BINDING_ID_64), undefined)
  assert.equal(
    mockState.spawnCalls[0]!.args[1],
    path.join(os.homedir(), '.config', 'fnox', 'config.toml'),
  )

  // Null stdout, non-zero exit, and spawn error all return undefined.
  mockState.spawnResult = () => ({ status: 0, stdout: null })
  assert.equal(fnoxStore.readFnoxCredential(VALID_BINDING_ID), undefined)

  mockState.spawnResult = () => ({ status: 1, stdout: 'secret' })
  assert.equal(fnoxStore.readFnoxCredential(VALID_BINDING_ID), undefined)

  mockState.spawnResult = () => ({
    error: new Error('ENOENT'),
    status: 0,
    stdout: 'secret',
  })
  assert.equal(fnoxStore.readFnoxCredential(VALID_BINDING_ID), undefined)

  assert.throws(
    () => fnoxStore.readFnoxCredential('not-valid'),
    /fnox credential binding ID is invalid/u,
  )
})

test('writeFnoxCredential ensures provider and writes credential value', () => {
  mockState.env = { HOME: '/tmp/home-a' }
  mockState.spawnResult = () => ({ status: 0, stdout: '' })

  assert.equal(fnoxStore.writeFnoxCredential(VALID_BINDING_ID, 'tok-123'), true)
  assert.equal(mockState.spawnCalls.length, 2)
  assert.deepEqual(mockState.spawnCalls[0]!.args, [
    '--config',
    path.join('/tmp/home-a', '.config', 'fnox', 'config.toml'),
    'provider',
    'add',
    'vowen',
    'keychain',
    '--global',
  ])
  assert.deepEqual(mockState.spawnCalls[1]!.args, [
    '--config',
    path.join('/tmp/home-a', '.config', 'fnox', 'config.toml'),
    'set',
    `VOWEN_CREDENTIAL_${VALID_BINDING_ID.toUpperCase()}`,
    '--global',
    '--provider',
    'vowen',
    '--key-name',
    VALID_BINDING_ID,
  ])
  assert.equal(mockState.spawnCalls[1]!.options['input'], 'tok-123')

  mockState.spawnResult = (_cmd, args) =>
    args[2] === 'set' ? { status: 1, stdout: '' } : { status: 0, stdout: '' }
  assert.equal(
    fnoxStore.writeFnoxCredential(VALID_BINDING_ID, 'tok-123'),
    false,
  )

  mockState.spawnResult = (_cmd, args) =>
    args[2] === 'set'
      ? { error: new Error('fail'), status: 0, stdout: '' }
      : { status: 0, stdout: '' }
  assert.equal(
    fnoxStore.writeFnoxCredential(VALID_BINDING_ID, 'tok-123'),
    false,
  )
})

test('promptFnoxCredential ensures provider, inherits stdio, and returns exit status', () => {
  mockState.spawnResult = (_cmd, args) =>
    args[2] === 'set' ? { status: 0 } : { status: 0 }
  assert.equal(fnoxStore.promptFnoxCredential(VALID_BINDING_ID), 0)
  assert.equal(mockState.spawnCalls.length, 2)
  assert.equal(mockState.spawnCalls[1]!.options['stdio'], 'inherit')

  mockState.spawnResult = (_cmd, args) =>
    args[2] === 'set' ? { status: 2 } : { status: 0 }
  assert.equal(fnoxStore.promptFnoxCredential(VALID_BINDING_ID), 2)

  mockState.spawnResult = (_cmd, args) =>
    args[2] === 'set' ? { status: null } : { status: 0 }
  assert.equal(fnoxStore.promptFnoxCredential(VALID_BINDING_ID), 1)
})
