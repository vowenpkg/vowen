import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { CredentialKeychainReadError } from '../../../../../.vowen/scripts/auth/keychain/store.mts'

interface KeychainSourcesMockState {
  promptCalls: string[]
  spawnCalls: Array<{
    args: string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnResult: () => {
    error?: Error | undefined
    status: number | null
    stdout?: string | null | undefined
  }
}

const MOCK_KEY = Symbol.for('vowen.auth.keychain-sources.test.mocks')
const mockState: KeychainSourcesMockState = {
  promptCalls: [],
  spawnCalls: [],
  spawnResult: () => ({ status: 0, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'auth/capture/keychain-sources.mts'),
).href

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_QUERY = '?keychain-sources-mock=1'

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('process/child-process.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.auth.keychain-sources.test.mocks')]
export function spawnSync(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args: [...args], options })
  return state.spawnResult()
}
`,
  ],
  [
    `${scriptUrl('auth/keychain-prompt.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.auth.keychain-sources.test.mocks')]
export async function withCredentialKeychainRead(key, operation) {
  state.promptCalls.push(key)
  return await operation()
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

const sources =
  await import('../../../../../.vowen/scripts/auth/capture/keychain-sources.mts')

test.beforeEach(() => {
  mockState.promptCalls.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnResult = () => ({ status: 0, stdout: '' })
})

test('readOsxKeychainGithubCredential parses valid passwords and ignores short or missing ones', async () => {
  const validToken = 'gho_1234567890abcdefghij'
  mockState.spawnResult = () => ({
    status: 0,
    stdout: `protocol=https\nhost=github.com\nusername=octocat\npassword=  ${validToken}  \n`,
  })

  assert.equal(await sources.readOsxKeychainGithubCredential(), validToken)
  assert.equal(mockState.promptCalls.length, 1)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]!.command, 'git')
  assert.deepEqual(mockState.spawnCalls[0]!.args, [
    '-c',
    'credential.helper=',
    '-c',
    'credential.helper=osxkeychain',
    'credential',
    'fill',
  ])

  mockState.spawnResult = () => ({
    status: 0,
    stdout: 'password=short_token\n',
  })
  assert.equal(await sources.readOsxKeychainGithubCredential(), undefined)

  mockState.spawnResult = () => ({
    status: 0,
    stdout: 'username=octocat\n',
  })
  assert.equal(await sources.readOsxKeychainGithubCredential(), undefined)

  mockState.spawnResult = () => ({
    status: 0,
    stdout: null,
  })
  assert.equal(await sources.readOsxKeychainGithubCredential(), undefined)
})

test('readOsxKeychainGithubCredential throws CredentialKeychainReadError on failure or cancellation', async () => {
  mockState.spawnResult = () => ({ status: 128, stdout: '' })
  await assert.rejects(
    () => sources.readOsxKeychainGithubCredential(),
    error => {
      assert.ok(error instanceof CredentialKeychainReadError)
      assert.equal(error.reason, 'cancelled')
      assert.equal(error.status, 128)
      return true
    },
  )

  mockState.spawnResult = () => ({ status: 1, stdout: '' })
  await assert.rejects(
    () => sources.readOsxKeychainGithubCredential(),
    error => {
      assert.ok(error instanceof CredentialKeychainReadError)
      assert.equal(error.reason, 'uncertain-failure')
      assert.equal(error.status, 1)
      return true
    },
  )

  mockState.spawnResult = () => ({
    error: new Error('ENOENT'),
    status: 0,
    stdout: '',
  })
  await assert.rejects(
    () => sources.readOsxKeychainGithubCredential(),
    error => {
      assert.ok(error instanceof CredentialKeychainReadError)
      assert.equal(error.reason, 'uncertain-failure')
      assert.equal(error.status, 0)
      return true
    },
  )
})
