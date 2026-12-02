import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { SOCKET_API_BASE_URL } from '../../../../packages/pasta/codemods/source/constants/socket.mts'
import { HttpResponseError } from '../../../../.vowen/scripts/http-request/response-types.mts'
import type { HttpResponse } from '../../../../.vowen/scripts/http-request/response-types.mts'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface HttpCall {
  options: Record<string, unknown>
  url: string
}

interface AuthStatusMockState {
  env: Record<string, string | undefined>
  httpCalls: HttpCall[]
  httpHandler: (
    url: string,
    options: Record<string, unknown>,
  ) => Promise<unknown>
  HttpResponseError: typeof HttpResponseError
  isWin32: boolean
  keychainToken: string | undefined
  spawnCalls: SpawnCall[]
  spawnHandler: (call: SpawnCall) => Promise<{
    code: number | null
    stderr?: unknown
    stdout?: unknown
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.authStatusMocks')
const mockState: AuthStatusMockState = {
  HttpResponseError,
  env: {},
  httpCalls: [],
  httpHandler: async () => ({}),
  isWin32: false,
  keychainToken: undefined,
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0, stderr: '', stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:auth-status-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authStatusMocks')]
          export function isWin32() {
            return state.isWin32
          }
        `,
      }
    }
    if (url === 'mock:auth-status-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authStatusMocks')]
          export const HttpResponseError = state.HttpResponseError
          export async function httpJson(url, options = {}) {
            state.httpCalls.push({ url, options })
            return await state.httpHandler(url, options)
          }
        `,
      }
    }
    if (url === 'mock:auth-status-spawn') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authStatusMocks')]
          export function spawn(command, args = [], options = {}) {
            const call = { command, args: [...args], options }
            state.spawnCalls.push(call)
            return state.spawnHandler(call)
          }
        `,
      }
    }
    if (url === 'mock:auth-status-runtime') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authStatusMocks')]
          export function getEnvValue(key) {
            return state.env[key]
          }
        `,
      }
    }
    if (url === 'mock:auth-status-keychain') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.authStatusMocks')]
          export async function readTokenFromKeychain() {
            return state.keychainToken
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/lib/auth-status.mts')) {
      if (specifier === '../constants/platform.mts') {
        return { shortCircuit: true, url: 'mock:auth-status-platform' }
      }
      if (specifier === '../http-request.mts') {
        return { shortCircuit: true, url: 'mock:auth-status-http' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:auth-status-spawn' }
      }
      if (specifier === '../paths/runtime.mts') {
        return { shortCircuit: true, url: 'mock:auth-status-runtime' }
      }
      if (specifier === '../setup/security/lib/token-storage.mts') {
        return { shortCircuit: true, url: 'mock:auth-status-keychain' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  classifyProbeFailure,
  formatCredentials,
  readAllCredentials,
  readGhStatus,
  readNpmStatus,
  readVowenTokenStatus,
} = await import('../../../../.vowen/scripts/lib/auth-status.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.env = {}
  mockState.httpCalls.length = 0
  mockState.httpHandler = async () => ({})
  mockState.isWin32 = false
  mockState.keychainToken = undefined
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async () => ({ code: 0, stderr: '', stdout: '' })
}

function makeHttpError(status: number, statusText = 'Err'): HttpResponseError {
  const response: HttpResponse = {
    arrayBuffer: () => new ArrayBuffer(0),
    body: Buffer.alloc(0),
    headers: {},
    json: () => ({}),
    ok: false,
    status,
    statusText,
    text: () => '',
  }
  return new HttpResponseError(response)
}

test('classifyProbeFailure distinguishes ENOENT, numeric exit/code, and unknown errors', () => {
  const cfg = {
    absentDetail: 'missing binary',
    deadDetail: 'rejected',
    name: 'tool',
    remedy: 'pnpm fix',
  }

  assert.deepEqual(classifyProbeFailure({ code: 'ENOENT' }, cfg), {
    detail: 'missing binary',
    name: 'tool',
    remedy: 'pnpm fix',
    state: 'absent',
  })

  assert.deepEqual(classifyProbeFailure({ exitCode: 1 }, cfg), {
    detail: 'rejected',
    name: 'tool',
    remedy: 'pnpm fix',
    state: 'dead',
  })

  assert.deepEqual(classifyProbeFailure({ code: 2 }, cfg), {
    detail: 'rejected',
    name: 'tool',
    remedy: 'pnpm fix',
    state: 'dead',
  })

  assert.deepEqual(classifyProbeFailure(undefined, cfg), {
    detail: 'the probe could not run, so the credential is untested',
    name: 'tool',
    remedy: 'pnpm fix',
    state: 'unknown',
  })
})

test('readGhStatus handles ok (with and without scopes), non-zero exit, and thrown errors', async () => {
  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 0,
    stderr: "Logged in to github.com\n  - Token scopes: 'repo', 'read:org'\n",
    stdout: '',
  })
  assert.deepEqual(await readGhStatus(), {
    detail: "logged in, scopes 'repo', 'read:org'",
    name: 'gh',
    remedy: 'pnpm gh login',
    state: 'ok',
  })
  assert.deepEqual(mockState.spawnCalls[0], {
    args: ['auth', 'status'],
    command: 'gh',
    options: { stdioString: true },
  })

  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 0,
    stderr: undefined,
    stdout: undefined,
  })
  assert.deepEqual(await readGhStatus(), {
    detail: 'logged in',
    name: 'gh',
    remedy: 'pnpm gh login',
    state: 'ok',
  })

  resetMocks()
  mockState.spawnHandler = async () => ({ code: 1, stderr: '', stdout: '' })
  assert.deepEqual(await readGhStatus(), {
    detail: 'not logged in to any GitHub host',
    name: 'gh',
    remedy: 'pnpm gh login',
    state: 'dead',
  })

  resetMocks()
  mockState.spawnHandler = async () => {
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  }
  assert.deepEqual(await readGhStatus(), {
    detail: 'the gh CLI is not installed',
    name: 'gh',
    remedy: 'pnpm gh login',
    state: 'absent',
  })
})

test('readNpmStatus handles ok, non-zero exit, and thrown errors', async () => {
  resetMocks()
  mockState.isWin32 = true
  mockState.spawnHandler = async () => ({ code: 0, stdout: '  octocat  \n' })
  assert.deepEqual(await readNpmStatus(), {
    detail: 'logged in as octocat',
    name: 'npm',
    remedy: 'pnpm run npm:auth login',
    state: 'ok',
  })
  assert.deepEqual(mockState.spawnCalls[0], {
    args: ['whoami'],
    command: 'pnpm',
    options: { shell: true, stdioString: true },
  })

  resetMocks()
  mockState.spawnHandler = async () => ({ code: 0, stdout: undefined })
  assert.deepEqual(await readNpmStatus(), {
    detail: 'logged in as ',
    name: 'npm',
    remedy: 'pnpm run npm:auth login',
    state: 'ok',
  })

  resetMocks()
  mockState.spawnHandler = async () => ({ code: 1, stderr: 'E401' })
  assert.deepEqual(await readNpmStatus(), {
    detail: 'the registry rejected the stored credential',
    name: 'npm',
    remedy: 'pnpm run npm:auth login',
    state: 'dead',
  })

  resetMocks()
  mockState.spawnHandler = async () => {
    throw Object.assign(new Error('not found'), { code: 'ENOENT' })
  }
  assert.deepEqual(await readNpmStatus(), {
    detail: 'pnpm is not installed',
    name: 'npm',
    remedy: 'pnpm run npm:auth login',
    state: 'absent',
  })
})

test('readVowenTokenStatus resolves token sources and maps HTTP / network failures', async () => {
  resetMocks()
  assert.deepEqual(await readVowenTokenStatus(), {
    detail: 'no token is configured',
    name: 'socket-api-token',
    remedy: 'pnpm run setup:security',
    state: 'absent',
  })
  assert.equal(mockState.httpCalls.length, 0)

  // Explicit token takes precedence and encodes Basic auth.
  resetMocks()
  mockState.env['SOCKET_API_TOKEN'] = 'env-tok'
  assert.deepEqual(await readVowenTokenStatus({ token: 'explicit-tok' }), {
    detail: 'accepted',
    name: 'socket-api-token',
    remedy: 'pnpm run setup:security',
    state: 'ok',
  })
  assert.deepEqual(mockState.httpCalls[0], {
    options: {
      headers: {
        authorization: `Basic ${Buffer.from('explicit-tok:').toString('base64')}`,
      },
      timeout: 10_000,
    },
    url: `${SOCKET_API_BASE_URL}/quota`,
  })

  // Falls back through SOCKET_API_TOKEN -> SOCKET_API_KEY -> keychain.
  resetMocks()
  mockState.env['SOCKET_API_KEY'] = 'api-key-tok'
  assert.equal((await readVowenTokenStatus()).state, 'ok')
  assert.equal(
    (
      mockState.httpCalls[0]?.options['headers'] as
        | Record<string, string>
        | undefined
    )?.['authorization'],
    `Basic ${Buffer.from('api-key-tok:').toString('base64')}`,
  )

  resetMocks()
  mockState.keychainToken = 'keychain-tok'
  assert.equal((await readVowenTokenStatus()).state, 'ok')
  assert.equal(
    (
      mockState.httpCalls[0]?.options['headers'] as
        | Record<string, string>
        | undefined
    )?.['authorization'],
    `Basic ${Buffer.from('keychain-tok:').toString('base64')}`,
  )

  // 401 and 403 -> dead.
  for (const status of [401, 403]) {
    resetMocks()
    mockState.httpHandler = async () => {
      throw makeHttpError(status)
    }
    assert.deepEqual(await readVowenTokenStatus({ token: 'bad' }), {
      detail: `the Vowen API rejected it with HTTP ${status}`,
      name: 'socket-api-token',
      remedy: 'pnpm run setup:security',
      state: 'dead',
    })
  }

  // Other HTTP status -> unknown.
  resetMocks()
  mockState.httpHandler = async () => {
    throw makeHttpError(503, 'Service Unavailable')
  }
  assert.deepEqual(await readVowenTokenStatus({ token: 'tok' }), {
    detail: 'unexpected HTTP 503 from the probe',
    name: 'socket-api-token',
    remedy: 'pnpm run setup:security',
    state: 'unknown',
  })

  // Non-HTTP error -> unknown.
  resetMocks()
  mockState.httpHandler = async () => {
    throw new Error('ECONNREFUSED')
  }
  assert.deepEqual(await readVowenTokenStatus({ token: 'tok' }), {
    detail: `could not reach ${SOCKET_API_BASE_URL}/quota: ECONNREFUSED`,
    name: 'socket-api-token',
    remedy: 'pnpm run setup:security',
    state: 'unknown',
  })
})

test('readAllCredentials and formatCredentials aggregate and render all states', async () => {
  resetMocks()
  mockState.env['SOCKET_API_TOKEN'] = 'live-tok'
  mockState.spawnHandler = async call => {
    if (call.command === 'gh') {
      return { code: 0, stdout: 'Token scopes: repo\n' }
    }
    return { code: 1, stderr: 'E401' }
  }

  const statuses = await readAllCredentials()
  assert.equal(statuses.length, 3)
  assert.equal(statuses[0]?.state, 'ok')
  assert.equal(statuses[1]?.state, 'dead')
  assert.equal(statuses[2]?.state, 'ok')

  const formatted = formatCredentials([
    ...statuses,
    {
      detail: 'no token is configured',
      name: 'extra',
      remedy: 'pnpm run setup:security',
      state: 'absent',
    },
  ])
  assert.equal(
    formatted,
    [
      'gh: ok (logged in, scopes repo)',
      'npm: dead (the registry rejected the stored credential)  → run: pnpm run npm:auth login',
      'socket-api-token: ok (accepted)',
      'extra: absent (no token is configured)  → run: pnpm run setup:security',
    ].join('\n'),
  )
})
