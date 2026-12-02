import assert from 'node:assert/strict'
import type { SpawnSyncReturns } from 'node:child_process'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { BalancerRefreshHealth } from '../../../../../../.vowen/scripts/ai/balancer/refresh/state.mts'

interface ServiceDrainMockState {
  readBalancerRefreshHealth?: (options?: {
    port?: number | undefined
  }) => Promise<BalancerRefreshHealth | undefined>
  spawnSync?: (
    command: string,
    args?: readonly string[],
    options?: Record<string, unknown>,
  ) => Partial<SpawnSyncReturns<string>>
}

const MOCK_KEY = Symbol.for('vowen.service-drain.test.mocks')
const mockState: ServiceDrainMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/balancer/service/drain.mts'),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const REFRESH_STATE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/balancer/refresh/state.mts'),
).href

const MOCK_CHILD_PROCESS_URL = 'vowen-mock://service-drain/child-process.mts'
const MOCK_REFRESH_STATE_URL = 'vowen-mock://service-drain/refresh-state.mts'

const CHILD_PROCESS_WRAPPER = `
const state = globalThis[Symbol.for('vowen.service-drain.test.mocks')]
export function spawnSync(command, args = [], options = {}) {
  if (!state.spawnSync) {
    throw new Error('Unexpected spawnSync call in test')
  }
  return state.spawnSync(command, args, options)
}
`

const REFRESH_STATE_WRAPPER = `
const state = globalThis[Symbol.for('vowen.service-drain.test.mocks')]
export async function readBalancerRefreshHealth(options = {}) {
  if (!state.readBalancerRefreshHealth) {
    return undefined
  }
  return state.readBalancerRefreshHealth(options)
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === CHILD_PROCESS_URL) {
        return { ...resolved, shortCircuit: true, url: MOCK_CHILD_PROCESS_URL }
      }
      if (resolved.url === REFRESH_STATE_URL) {
        return { ...resolved, shortCircuit: true, url: MOCK_REFRESH_STATE_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_CHILD_PROCESS_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: CHILD_PROCESS_WRAPPER,
      }
    }
    if (url === MOCK_REFRESH_STATE_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: REFRESH_STATE_WRAPPER,
      }
    }
    return nextLoad(url, context)
  },
})

const { proxyProcessState, retireProxyGracefully, verifyProxyIdentity } =
  await import('../../../../../../.vowen/scripts/ai/balancer/service/drain.mts')

function makeHealth(
  overrides: Partial<BalancerRefreshHealth> = {},
): BalancerRefreshHealth {
  return {
    activeRequests: 0,
    fingerprint: 'a'.repeat(64),
    instance: '11111111-1111-4111-8111-111111111111',
    pending: false,
    pid: 4242,
    policy: 'auto',
    source: 'current',
    supervised: true,
    ...overrides,
  }
}

describe('service-drain', () => {
  beforeEach(() => {
    mockState.spawnSync = undefined
    mockState.readBalancerRefreshHealth = undefined
  })

  describe('proxyProcessState', () => {
    it('returns undefined for invalid or system pids without spawning ps', () => {
      let called = false
      mockState.spawnSync = () => {
        called = true
        return { status: 0, stdout: 'S\n' }
      }

      for (const badPid of [
        0,
        1,
        -10,
        1.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
      ]) {
        assert.equal(proxyProcessState(badPid), undefined)
      }
      assert.equal(called, false)
    })

    it('returns undefined when ps errors, terminates with signal, or returns unexpected status', () => {
      const responses: Array<Partial<SpawnSyncReturns<string>>> = [
        { error: new Error('ENOENT'), status: null, stdout: '' },
        { signal: 'SIGTERM', status: null, stdout: '' },
        { status: 2, stdout: '' },
        { status: null, stdout: 'S\n' },
      ]
      mockState.spawnSync = () => responses.shift()!

      assert.equal(proxyProcessState(4242), undefined)
      assert.equal(proxyProcessState(4242), undefined)
      assert.equal(proxyProcessState(4242), undefined)
      assert.equal(proxyProcessState(4242), undefined)
    })

    it('handles status 1 for missing process vs unexpected stdout', () => {
      let idx = 0
      mockState.spawnSync = (command, args, options) => {
        assert.equal(command, 'ps')
        assert.deepEqual(args, ['-p', '4242', '-o', 'stat='])
        assert.deepEqual(options, { encoding: 'utf8' })
        idx += 1
        return idx === 1
          ? { status: 1, stdout: '  \n' }
          : { status: 1, stdout: 'ps: illegal option\n' }
      }

      assert.equal(proxyProcessState(4242), '')
      assert.equal(proxyProcessState(4242), undefined)
    })

    it('validates ps stat strings when status is 0', () => {
      const stdouts = [' Ss+\n', 'Z+\n', 'R<\n', '   \n', 'BOGUS\n', '123\n']
      mockState.spawnSync = () => ({ status: 0, stdout: stdouts.shift()! })

      assert.equal(proxyProcessState(4242), 'Ss+')
      assert.equal(proxyProcessState(4242), 'Z+')
      assert.equal(proxyProcessState(4242), 'R<')
      assert.equal(proxyProcessState(4242), undefined)
      assert.equal(proxyProcessState(4242), undefined)
      assert.equal(proxyProcessState(4242), undefined)
    })
  })

  describe('retireProxyGracefully', () => {
    it('returns false when initial state cannot be determined', async t => {
      const killMock = mock.method(process, 'kill')
      t.after(() => killMock.mock.restore())

      mockState.spawnSync = () => ({ status: 2, stdout: '' })
      assert.equal(await retireProxyGracefully(4242), false)
      assert.equal(await retireProxyGracefully(1), false)
      assert.equal(killMock.mock.callCount(), 0)
    })

    it('returns true immediately when process is already absent or a zombie', async t => {
      const killMock = mock.method(process, 'kill')
      t.after(() => killMock.mock.restore())

      const states = [
        { status: 1, stdout: '' },
        { status: 0, stdout: 'Z+\n' },
      ]
      mockState.spawnSync = () => states.shift()!

      assert.equal(await retireProxyGracefully(4242), true)
      assert.equal(await retireProxyGracefully(4242), true)
      assert.equal(killMock.mock.callCount(), 0)
    })

    it('returns false when sending SIGTERM throws', async t => {
      const killMock = mock.method(process, 'kill', () => {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      })
      t.after(() => killMock.mock.restore())

      mockState.spawnSync = () => ({ status: 0, stdout: 'S\n' })

      assert.equal(await retireProxyGracefully(4242), false)
      assert.equal(killMock.mock.callCount(), 1)
      assert.deepEqual(killMock.mock.calls[0]?.arguments, [4242, 'SIGTERM'])
    })

    it('returns false if state becomes undefined while polling after SIGTERM', async t => {
      const killMock = mock.method(process, 'kill', () => true)
      t.after(() => killMock.mock.restore())

      const states: Array<Partial<SpawnSyncReturns<string>>> = [
        { status: 0, stdout: 'S\n' },
        { status: 2, stdout: '' },
      ]
      mockState.spawnSync = () => states.shift()!

      assert.equal(await retireProxyGracefully(4242), false)
      assert.equal(killMock.mock.callCount(), 1)
    })

    it('returns true when process exits or becomes zombie after SIGTERM, including after polling delay', async t => {
      const killMock = mock.method(process, 'kill', () => true)
      t.after(() => killMock.mock.restore())

      const states: Array<Partial<SpawnSyncReturns<string>>> = [
        { status: 0, stdout: 'S\n' },
        { status: 0, stdout: 'S\n' },
        { status: 1, stdout: '' },
        { status: 0, stdout: 'S\n' },
        { status: 0, stdout: 'Z\n' },
      ]
      mockState.spawnSync = () => states.shift()!

      assert.equal(await retireProxyGracefully(4242, { timeoutMs: 250 }), true)
      assert.equal(await retireProxyGracefully(4242), true)
      assert.equal(killMock.mock.callCount(), 2)
    })

    it('returns false when timeout expires before process exits', async t => {
      const killMock = mock.method(process, 'kill', () => true)
      t.after(() => killMock.mock.restore())

      mockState.spawnSync = () => ({ status: 0, stdout: 'S\n' })

      assert.equal(await retireProxyGracefully(4242, { timeoutMs: 0 }), false)
      assert.equal(await retireProxyGracefully(4242, { timeoutMs: 15 }), false)
      assert.equal(killMock.mock.callCount(), 2)
    })
  })

  describe('verifyProxyIdentity', () => {
    const script = '/opt/vowen/proxy.mts'

    it('returns false for invalid pids without querying health or ps', async () => {
      let healthCalls = 0
      let spawnCalls = 0
      mockState.readBalancerRefreshHealth = async () => {
        healthCalls += 1
        return makeHealth()
      }
      mockState.spawnSync = () => {
        spawnCalls += 1
        return { status: 0, stdout: `${process.execPath} ${script}\n` }
      }

      for (const badPid of [0, 1, -3, 3.14, Number.NaN]) {
        assert.equal(
          await verifyProxyIdentity(badPid, { port: 7778, script }),
          false,
        )
      }
      assert.equal(healthCalls, 0)
      assert.equal(spawnCalls, 0)
    })

    it('returns false when health is missing or reports a different pid', async () => {
      let requestedPort: number | undefined
      let spawnCalls = 0
      const healths: Array<BalancerRefreshHealth | undefined> = [
        undefined,
        makeHealth({ pid: 9999 }),
      ]
      mockState.readBalancerRefreshHealth = async options => {
        requestedPort = options?.port
        return healths.shift()
      }
      mockState.spawnSync = () => {
        spawnCalls += 1
        return { status: 0, stdout: '' }
      }

      assert.equal(
        await verifyProxyIdentity(4242, { port: 8888, script }),
        false,
      )
      assert.equal(requestedPort, 8888)
      assert.equal(
        await verifyProxyIdentity(4242, { port: 8889, script }),
        false,
      )
      assert.equal(requestedPort, 8889)
      assert.equal(spawnCalls, 0)
    })

    it('returns false when ps command fails', async () => {
      mockState.readBalancerRefreshHealth = async () =>
        makeHealth({ pid: 4242 })
      const results: Array<Partial<SpawnSyncReturns<string>>> = [
        { error: new Error('EPERM'), status: null, stdout: '' },
        { signal: 'SIGKILL', status: null, stdout: '' },
        { status: 1, stdout: '' },
      ]
      mockState.spawnSync = () => results.shift()!

      assert.equal(
        await verifyProxyIdentity(4242, { port: 7778, script }),
        false,
      )
      assert.equal(
        await verifyProxyIdentity(4242, { port: 7778, script }),
        false,
      )
      assert.equal(
        await verifyProxyIdentity(4242, { port: 7778, script }),
        false,
      )
    })

    it('matches exact command or command with trailing arguments and rejects lookalikes', async () => {
      mockState.readBalancerRefreshHealth = async () =>
        makeHealth({ pid: 4242 })
      const expected = `${process.execPath} ${script}`
      const commands = [
        `${expected}\n`,
        `  ${expected} --port 7778  \n`,
        `${expected}2 --port 7778\n`,
        '/usr/bin/python3 /opt/other.py\n',
      ]
      mockState.spawnSync = (command, args, options) => {
        assert.equal(command, 'ps')
        assert.deepEqual(args, ['-p', '4242', '-o', 'command='])
        assert.deepEqual(options, { encoding: 'utf8' })
        return { status: 0, stdout: commands.shift()! }
      }

      assert.equal(
        await verifyProxyIdentity(4242, { port: 7778, script }),
        true,
      )
      assert.equal(
        await verifyProxyIdentity(4242, { port: 7778, script }),
        true,
      )
      assert.equal(
        await verifyProxyIdentity(4242, { port: 7778, script }),
        false,
      )
      assert.equal(
        await verifyProxyIdentity(4242, { port: 7778, script }),
        false,
      )
    })
  })
})
