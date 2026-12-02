import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'

interface MockState {
  authScopes: readonly string[]
  deviceFlowCalls: Array<{
    spawnFn: unknown
    options: Record<string, unknown>
  }>
  deviceFlowImpl: (
    spawnFn: unknown,
    options: Record<string, unknown>,
  ) => Promise<number>
  spawnSyncCalls: Array<{
    command: string
    args: readonly string[]
    options: Record<string, unknown>
  }>
  spawnSyncImpl: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { status: number | null; stdout: string; stderr: string }
}

const MOCK_KEY = Symbol.for('vowen.test.ghScopeLeaseMocks')
const GH_AUTH_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../.vowen/scripts/registry/gh-auth.mts', import.meta.url),
  ),
).href
const mockSpawnSentinel = function mockSpawn(): never {
  throw new Error('mock spawn should not be invoked directly')
}

const mockState: MockState = {
  authScopes: [],
  deviceFlowCalls: [],
  deviceFlowImpl: async () => 0,
  spawnSyncCalls: [],
  spawnSyncImpl: () => ({ status: 0, stdout: '', stderr: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gh-scope-lease-auth') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export {
            formatScopeGrantMismatch,
            refreshScopeArgs,
          } from ${JSON.stringify(GH_AUTH_URL)}
          const state = globalThis[Symbol.for('vowen.test.ghScopeLeaseMocks')]
          export function readGhAuthState() {
            return {
              account: 'alice',
              authenticated: true,
              keyring: true,
              scopes: state.authScopes,
              tokenSource: 'keyring',
            }
          }
        `,
      }
    }
    if (url === 'mock:gh-scope-lease-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghScopeLeaseMocks')]
          export const spawn = state.spawnSentinel
          export function spawnSync(command, args = [], options = {}) {
            state.spawnSyncCalls.push({ command, args, options })
            return state.spawnSyncImpl(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:gh-scope-lease-device-flow') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghScopeLeaseMocks')]
          export async function spawnGhDeviceFlowWith(spawnFn, options = {}) {
            state.deviceFlowCalls.push({ spawnFn, options })
            return await state.deviceFlowImpl(spawnFn, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/gh-scope-lease.mts')
    ) {
      if (specifier === './gh-auth.mts') {
        return {
          shortCircuit: true,
          url: 'mock:gh-scope-lease-auth',
        }
      }
      if (specifier === 'node:child_process') {
        return {
          shortCircuit: true,
          url: 'mock:gh-scope-lease-child-process',
        }
      }
      if (specifier === './gh-device-flow.mts') {
        return {
          shortCircuit: true,
          url: 'mock:gh-scope-lease-device-flow',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})
;(
  mockState as unknown as { spawnSentinel: typeof mockSpawnSentinel }
).spawnSentinel = mockSpawnSentinel

const {
  acquireGhScopes,
  armGhScopeRelease,
  defaultGhScopeIo,
  ioOf,
  PUBLISH_GH_SCOPES,
  RELEASE_SIGNALS,
  releaseGhScopes,
  scopesToAcquire,
  scopesToRelease,
  withGhScopes,
  withHostsGuard,
} = await import('../../../../.vowen/scripts/registry/gh-scope-lease.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMockState(): void {
  mockState.authScopes = []
  mockState.deviceFlowCalls = []
  mockState.deviceFlowImpl = async () => 0
  mockState.spawnSyncCalls = []
  mockState.spawnSyncImpl = () => ({ status: 0, stdout: '', stderr: '' })
}

function captureLogger(t: test.TestContext): { log: string[]; warn: string[] } {
  const logger = getDefaultLogger()
  const logs = { log: [] as string[], warn: [] as string[] }
  t.mock.method(logger, 'log', (message: unknown) => {
    logs.log.push(String(message))
    return logger
  })
  t.mock.method(logger, 'warn', (message: unknown) => {
    logs.warn.push(String(message))
    return logger
  })
  return logs
}

test('pure helpers and constants compute acquire and release sets', () => {
  assert.deepEqual(PUBLISH_GH_SCOPES, ['workflow'])
  assert.deepEqual(RELEASE_SIGNALS, ['SIGHUP', 'SIGINT', 'SIGTERM'])
  assert.deepEqual(
    scopesToAcquire(['read:org'], ['read:org', 'workflow', 'write:packages']),
    ['workflow', 'write:packages'],
  )
  assert.deepEqual(
    scopesToRelease({
      acquired: ['workflow'],
      preHeld: ['read:org'],
      released: false,
    }),
    ['workflow'],
  )
  assert.deepEqual(
    scopesToRelease({
      acquired: ['workflow'],
      preHeld: ['read:org'],
      released: true,
    }),
    [],
  )
})

function withGhConfigDirSync<T>(
  t: test.TestContext,
  configDir: string,
  fn: () => T,
): T {
  const hadKey = Object.prototype.hasOwnProperty.call(
    process.env,
    'GH_CONFIG_DIR',
  )
  const previous = process.env['GH_CONFIG_DIR']
  process.env['GH_CONFIG_DIR'] = configDir
  t.after(() => {
    if (hadKey) {
      process.env['GH_CONFIG_DIR'] = previous
    } else {
      delete process.env['GH_CONFIG_DIR']
    }
  })
  return fn()
}

test('ioOf returns injected io or constructs the default io', () => {
  const customIo = {
    grant: async () => {},
    readScopes: () => ['read:org'],
    revoke: () => {},
  }
  assert.equal(ioOf({ io: customIo }), customIo)
  const fromEmpty = ioOf({})
  assert.equal(typeof fromEmpty.grant, 'function')
  assert.equal(typeof fromEmpty.readScopes, 'function')
  assert.equal(typeof fromEmpty.revoke, 'function')
  const fallback = ioOf()
  assert.equal(typeof fallback.grant, 'function')
  assert.equal(typeof fallback.readScopes, 'function')
  assert.equal(typeof fallback.revoke, 'function')
})

test('withHostsGuard preserves intact hosts.yml and restores wiped hosts.yml on success or error', async t => {
  resetMockState()
  const logs = captureLogger(t)
  const configDir = mkdtempSync(path.join(os.tmpdir(), 'gh-scope-hosts-'))
  t.after(() => rmSync(configDir, { recursive: true, force: true }))
  const hostsFile = path.join(configDir, 'hosts.yml')
  const validHosts = 'github.com:\n  user: alice\n  git_protocol: ssh\n'
  writeFileSync(hostsFile, validHosts, 'utf8')

  await withGhConfigDirSync(t, configDir, async () => {
    const okResult = await withHostsGuard(async () => 'kept')
    assert.equal(okResult, 'kept')
    assert.equal(readFileSync(hostsFile, 'utf8'), validHosts)
    assert.equal(logs.warn.length, 0)

    await assert.rejects(
      () =>
        withHostsGuard(async () => {
          writeFileSync(hostsFile, '{}\n', 'utf8')
          throw new Error('device flow failed')
        }),
      /device flow failed/u,
    )
    assert.equal(readFileSync(hostsFile, 'utf8'), validHosts)
    assert.equal(logs.warn.length, 1)
    assert.match(logs.warn[0]!, /put back/u)
  })
})

test('defaultGhScopeIo delegates grant, readScopes, and revoke with hosts guard', async t => {
  resetMockState()
  const logs = captureLogger(t)
  const configDir = mkdtempSync(path.join(os.tmpdir(), 'gh-scope-default-io-'))
  t.after(() => rmSync(configDir, { recursive: true, force: true }))
  const hostsFile = path.join(configDir, 'hosts.yml')
  const validHosts = 'github.com:\n  user: alice\n'
  writeFileSync(hostsFile, validHosts, 'utf8')

  const io = defaultGhScopeIo()

  await withGhConfigDirSync(t, configDir, async () => {
    await io.grant(['workflow', 'write:packages'])
    assert.equal(mockState.deviceFlowCalls.length, 1)
    assert.equal(mockState.deviceFlowCalls[0]!.spawnFn, mockSpawnSentinel)
    assert.deepEqual(mockState.deviceFlowCalls[0]!.options, {
      args: [
        'auth',
        'refresh',
        '-h',
        'github.com',
        '-s',
        'workflow,write:packages',
      ],
    })

    mockState.authScopes = ['read:org', 'workflow']
    assert.deepEqual(io.readScopes(), ['read:org', 'workflow'])

    mockState.spawnSyncImpl = () => ({ status: 0, stdout: '', stderr: '' })
    io.revoke(['workflow'])
    assert.equal(logs.warn.length, 0)

    mockState.spawnSyncImpl = () => {
      writeFileSync(hostsFile, '{}', 'utf8')
      return { status: 0, stdout: '', stderr: '' }
    }
    io.revoke(['workflow'])
    assert.equal(readFileSync(hostsFile, 'utf8'), validHosts)
    assert.equal(logs.warn.length, 1)
    assert.match(logs.warn[0]!, /put back/u)
  })
  assert.deepEqual(mockState.spawnSyncCalls[0]!.args, [
    'auth',
    'refresh',
    '-h',
    'github.com',
    '-r',
    'workflow',
  ])
  assert.deepEqual(mockState.spawnSyncCalls[0]!.options, { stdio: 'inherit' })
})

test('acquireGhScopes handles already-held scopes, successful grants, and read-back mismatches', async t => {
  const logs = captureLogger(t)

  const preHeldLease = await acquireGhScopes(
    { flow: 'npm:publish', scopes: ['workflow'] },
    {
      io: {
        grant: async () => {
          throw new Error('should not grant')
        },
        readScopes: () => ['read:org', 'workflow'],
        revoke: () => {},
      },
    },
  )
  assert.deepEqual(preHeldLease, {
    acquired: [],
    preHeld: ['workflow'],
    released: true,
  })
  assert.match(logs.log[0]!, /borrowing nothing, dropping nothing/u)

  let reads = 0
  const acquiredLease = await acquireGhScopes(
    { flow: 'npm:publish', scopes: ['read:org', 'workflow'] },
    {
      io: {
        grant: async () => {},
        readScopes: () => {
          reads += 1
          return reads === 1 ? ['read:org'] : ['read:org', 'workflow']
        },
        revoke: () => {},
      },
    },
  )
  assert.deepEqual(acquiredLease, {
    acquired: ['workflow'],
    preHeld: ['read:org'],
    released: false,
  })

  await assert.rejects(
    () =>
      acquireGhScopes(
        { flow: 'npm:publish', scopes: ['workflow'] },
        {
          io: {
            grant: async () => {},
            readScopes: () => ['read:org'],
            revoke: () => {},
          },
        },
      ),
    /npm:publish: the gh token did not come back carrying workflow/u,
  )
})

test('releaseGhScopes is synchronous and idempotent', t => {
  const logs = captureLogger(t)
  const revoked: Array<readonly string[]> = []
  const io = {
    grant: async () => {},
    readScopes: () => [],
    revoke: (scopes: readonly string[]) => {
      revoked.push(scopes)
    },
  }
  const lease = {
    acquired: ['workflow'],
    preHeld: ['read:org'],
    released: false,
  }

  releaseGhScopes(lease, { io })
  releaseGhScopes(lease, { io })

  assert.equal(lease.released, true)
  assert.deepEqual(revoked, [['workflow']])
  assert.deepEqual(logs.log, ['gh:auth: dropping the borrowed workflow scope.'])
})

test('armGhScopeRelease handles exit, signal re-raise, disarm, and default process target', t => {
  captureLogger(t)
  const target = new EventEmitter()
  const revoked: Array<readonly string[]> = []
  const io = {
    grant: async () => {},
    readScopes: () => [],
    revoke: (scopes: readonly string[]) => {
      revoked.push(scopes)
    },
  }
  const killed: Array<{ pid: number; signal: string | number | undefined }> = []
  t.mock.method(process, 'kill', (pid: number, signal?: string | number) => {
    killed.push({ pid, signal })
    return true
  })

  const exitLease = { acquired: ['workflow'], preHeld: [], released: false }
  const disarmExit = armGhScopeRelease(exitLease, { io, target })
  target.emit('exit')
  assert.equal(exitLease.released, true)
  assert.deepEqual(revoked, [['workflow']])
  disarmExit()
  for (const signal of [...RELEASE_SIGNALS, 'exit']) {
    assert.equal(target.listenerCount(signal), 0)
  }

  const signalLease = {
    acquired: ['write:packages'],
    preHeld: [],
    released: false,
  }
  armGhScopeRelease(signalLease, { io, target })
  target.emit('SIGINT')
  assert.equal(signalLease.released, true)
  assert.deepEqual(revoked, [['workflow'], ['write:packages']])
  assert.deepEqual(killed, [{ pid: process.pid, signal: 'SIGINT' }])
  for (const signal of [...RELEASE_SIGNALS, 'exit']) {
    assert.equal(target.listenerCount(signal), 0)
  }

  const processDisarm = armGhScopeRelease({
    acquired: [],
    preHeld: [],
    released: true,
  })
  processDisarm()
})

test('withGhScopes releases on normal return and on thrown errors', async t => {
  captureLogger(t)
  const events: string[] = []
  let heldScopes = ['read:org']
  const io = {
    grant: async (scopes: readonly string[]) => {
      events.push(`grant:${scopes.join(',')}`)
      heldScopes = [...heldScopes, ...scopes]
    },
    readScopes: () => heldScopes,
    revoke: (scopes: readonly string[]) => {
      events.push(`revoke:${scopes.join(',')}`)
      heldScopes = heldScopes.filter(scope => !scopes.includes(scope))
    },
  }

  const value = await withGhScopes(
    { flow: 'npm:publish', scopes: ['workflow'] },
    async () => {
      events.push('body:ok')
      return 42
    },
    { io },
  )
  assert.equal(value, 42)

  await assert.rejects(
    () =>
      withGhScopes(
        { flow: 'npm:publish', scopes: ['workflow'] },
        async () => {
          events.push('body:fail')
          throw new Error('boom')
        },
        { io },
      ),
    /boom/u,
  )

  assert.deepEqual(events, [
    'grant:workflow',
    'body:ok',
    'revoke:workflow',
    'grant:workflow',
    'body:fail',
    'revoke:workflow',
  ])
  assert.deepEqual(heldScopes, ['read:org'])
})
