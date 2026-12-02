import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

import type { McpAuthorizationUrlSpawn } from '../../../../../.vowen/scripts/mcp/connection/open-url.mts'

interface SpawnRecord {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface MockSpawnResult {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
}

const MOCK_KEY = Symbol.for('vowen.test.mcpOpenUrlMocks')

const mockState: {
  calls: SpawnRecord[]
  handler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<MockSpawnResult>
} = {
  calls: [],
  handler: async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:open-url-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpOpenUrlMocks')]
          export function spawn(command, args = [], options = {}) {
            state.calls.push({ command, args, options })
            return state.handler(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/mcp/connection/open-url.mts',
      ) &&
      specifier === '../../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: 'mock:open-url-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

const { openMcpAuthorizationUrl } =
  await import('../../../../../.vowen/scripts/mcp/connection/open-url.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMock(): void {
  mockState.calls.length = 0
  mockState.handler = async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  })
}

function createSpawnStub(
  handler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<MockSpawnResult>,
): { calls: SpawnRecord[]; spawn: McpAuthorizationUrlSpawn } {
  const calls: SpawnRecord[] = []
  const spawn = ((
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => {
    calls.push({ command, args, options })
    return handler(command, args, options)
  }) as unknown as McpAuthorizationUrlSpawn
  return { calls, spawn }
}

test('openMcpAuthorizationUrl uses process.platform and default spawn when deps are omitted', async () => {
  resetMock()
  const url = 'https://example.test/oauth'
  await openMcpAuthorizationUrl(url)

  assert.equal(mockState.calls.length, 1)
  const [call] = mockState.calls
  const expectedCommand =
    process.platform === 'win32'
      ? 'rundll32.exe'
      : process.platform === 'darwin'
        ? '/usr/bin/open'
        : 'xdg-open'
  const expectedArgs =
    process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url]
  assert.equal(call?.command, expectedCommand)
  assert.deepEqual(call?.args, expectedArgs)
  assert.deepEqual(call?.options, {
    stdio: 'ignore',
    timeout: 10_000,
    throws: false,
    windowsHide: true,
  })
})

test('openMcpAuthorizationUrl selects platform-specific commands', async () => {
  const url = 'https://example.test/auth'
  const cases: Array<{
    platform: NodeJS.Platform
    command: string
    args: string[]
  }> = [
    {
      platform: 'win32',
      command: 'rundll32.exe',
      args: ['url.dll,FileProtocolHandler', url],
    },
    {
      platform: 'darwin',
      command: '/usr/bin/open',
      args: [url],
    },
    {
      platform: 'linux',
      command: 'xdg-open',
      args: [url],
    },
  ]

  for (const entry of cases) {
    const stub = createSpawnStub(async () => ({
      code: 0,
      signal: null,
      stdout: '',
      stderr: '',
    }))
    await openMcpAuthorizationUrl(url, {
      platform: entry.platform,
      spawn: stub.spawn,
    })
    assert.equal(stub.calls.length, 1)
    assert.equal(stub.calls[0]?.command, entry.command)
    assert.deepEqual(stub.calls[0]?.args, entry.args)
  }
})

test('openMcpAuthorizationUrl falls back to Google Chrome on darwin', async () => {
  const url = 'https://example.test/fallback'
  let attempt = 0
  const stub = createSpawnStub(async () => {
    attempt += 1
    return {
      code: attempt === 1 ? 1 : 0,
      signal: null,
      stdout: '',
      stderr: '',
    }
  })

  await openMcpAuthorizationUrl(url, {
    platform: 'darwin',
    spawn: stub.spawn,
  })

  assert.equal(stub.calls.length, 2)
  assert.equal(stub.calls[0]?.command, '/usr/bin/open')
  assert.deepEqual(stub.calls[0]?.args, [url])
  assert.equal(stub.calls[1]?.command, '/usr/bin/open')
  assert.deepEqual(stub.calls[1]?.args, ['-a', 'Google Chrome', url])
})

test('openMcpAuthorizationUrl reports sanitized failure details when darwin default and fallback fail', async () => {
  const url = 'https://example.test/fail'

  // Exit codes (integer vs non-integer/null)
  const exitStub = createSpawnStub(async (_command, args) => ({
    code: args.includes('Google Chrome') ? null : -1,
    signal: null,
    stdout: '',
    stderr: '',
  }))
  await assert.rejects(
    openMcpAuthorizationUrl(url, {
      platform: 'darwin',
      spawn: exitStub.spawn,
    }),
    /Saw: default browser URL opener exited with -1; Chrome fallback URL opener exited with unknown\./,
  )

  // Signals and spawn error codes
  const signalStub = createSpawnStub(async (_command, args) => {
    if (args.includes('Google Chrome')) {
      throw Object.assign(new Error('spawn failed'), { code: 'ENOENT' })
    }
    return {
      code: null,
      signal: 'SIGTERM',
      stdout: '',
      stderr: '',
    }
  })
  await assert.rejects(
    openMcpAuthorizationUrl(url, {
      platform: 'darwin',
      spawn: signalStub.spawn,
    }),
    /Saw: default browser URL opener received signal SIGTERM; Chrome fallback URL opener could not start \(ENOENT\)\./,
  )

  // Non-matching error code and non-Error throws fall back to unknown launch error
  const unknownStub = createSpawnStub(async (_command, args) => {
    if (args.includes('Google Chrome')) {
      throw Object.assign(new Error('bad code'), { code: 'bad-code' })
    }
    return {
      get signal(): NodeJS.Signals | null {
        throw 'non-error-throw'
      },
      code: 0,
      stdout: '',
      stderr: '',
    }
  })
  await assert.rejects(
    openMcpAuthorizationUrl(url, {
      platform: 'darwin',
      spawn: unknownStub.spawn,
    }),
    /Saw: default browser unknown launch error; Chrome fallback unknown launch error\./,
  )

  // Primitive spawn rejection is wrapped into URL opener could not start (unknown error)
  const primitiveRejectStub = createSpawnStub(async () => {
    throw 'non-object-failure'
  })
  await assert.rejects(
    openMcpAuthorizationUrl(url, {
      platform: 'darwin',
      spawn: primitiveRejectStub.spawn,
    }),
    /Saw: default browser unknown launch error; Chrome fallback unknown launch error\./,
  )
})

test('openMcpAuthorizationUrl reports platform failure on non-darwin platforms without Chrome fallback', async () => {
  const stub = createSpawnStub(async () => ({
    code: 1,
    signal: null,
    stdout: '',
    stderr: '',
  }))
  await assert.rejects(
    openMcpAuthorizationUrl('https://example.test/linux-fail', {
      platform: 'linux',
      spawn: stub.spawn,
    }),
    /Saw: the platform browser opener failed\./,
  )
  assert.equal(stub.calls.length, 1)
})
