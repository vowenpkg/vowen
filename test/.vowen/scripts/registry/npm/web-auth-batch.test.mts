import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import type * as WebAuthBatchModule from '../../../../../.vowen/scripts/registry/npm/web-auth-batch.mts'

interface FakeChild extends EventEmitter {
  stdout: EventEmitter | null
}

interface SpawnCall {
  args: string[]
  command: string
  options: Record<string, unknown>
}

interface MockState {
  spawnCalls: SpawnCall[]
  spawnImpl: (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => FakeChild
  win32: boolean
}

const MOCK_KEY = Symbol.for('vowen.registry.web-auth-batch.test.mocks')

function createFakeChild(withStdout = true): FakeChild {
  const child = new EventEmitter() as FakeChild
  child.stdout = withStdout ? new EventEmitter() : null
  return child
}

const mockState: MockState = {
  spawnCalls: [],
  spawnImpl: () => {
    const child = createFakeChild()
    queueMicrotask(() => {
      child.emit('close', 0)
    })
    return child
  },
  win32: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:web-auth-batch-cp') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.registry.web-auth-batch.test.mocks')]
          export function spawn(command, args, options) {
            state.spawnCalls.push({ command, args: [...args], options })
            return state.spawnImpl(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:web-auth-batch-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.registry.web-auth-batch.test.mocks')]
          export function isWin32() {
            return state.win32
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/npm/web-auth-batch.mts',
      )
    ) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:web-auth-batch-cp' }
      }
      if (specifier === '../../constants/platform.mts') {
        return { shortCircuit: true, url: 'mock:web-auth-batch-platform' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const webAuthBatch =
  (await import('../../../../../.vowen/scripts/registry/npm/web-auth-batch.mts')) as typeof WebAuthBatchModule

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetTestState(t: test.TestContext): void {
  const prevNoOpen = process.env[webAuthBatch.NO_OPEN_ENV]
  delete process.env[webAuthBatch.NO_OPEN_ENV]
  mockState.spawnCalls = []
  mockState.win32 = false
  webAuthBatch.resetBatchAuthPolicy()
  t.after(() => {
    webAuthBatch.resetBatchAuthPolicy()
    if (prevNoOpen === undefined) {
      delete process.env[webAuthBatch.NO_OPEN_ENV]
    } else {
      process.env[webAuthBatch.NO_OPEN_ENV] = prevNoOpen
    }
  })
}

test('outputNeedsReauth detects EOTP codes and web-auth prompt prose', () => {
  assert.equal(webAuthBatch.outputNeedsReauth('npm error code EOTP'), true)
  assert.equal(webAuthBatch.outputNeedsReauth('EOTP\n'), true)
  assert.equal(
    webAuthBatch.outputNeedsReauth(
      'Authenticate your account at: https://www.npmjs.com/auth/cli/123',
    ),
    true,
  )
  assert.equal(
    webAuthBatch.outputNeedsReauth(
      'open this url in your browser to authenticate: https://www.npmjs.com/login',
    ),
    true,
  )
  assert.equal(webAuthBatch.outputNeedsReauth('EOTP123'), false)
  assert.equal(webAuthBatch.outputNeedsReauth('npm error code E403'), false)
  assert.equal(webAuthBatch.outputNeedsReauth(''), false)
})

test('batchAuthEnv allows first call to open browser and suppresses subsequent calls', t => {
  resetTestState(t)

  const first = webAuthBatch.batchAuthEnv()
  assert.equal(first[webAuthBatch.NO_OPEN_ENV], undefined)

  const second = webAuthBatch.batchAuthEnv()
  assert.equal(second[webAuthBatch.NO_OPEN_ENV], '1')

  const third = webAuthBatch.batchAuthEnv()
  assert.equal(third[webAuthBatch.NO_OPEN_ENV], '1')

  webAuthBatch.allowReauthOnce()
  const afterReauth = webAuthBatch.batchAuthEnv()
  assert.equal(afterReauth[webAuthBatch.NO_OPEN_ENV], undefined)

  const afterReauthSecond = webAuthBatch.batchAuthEnv()
  assert.equal(afterReauthSecond[webAuthBatch.NO_OPEN_ENV], '1')

  webAuthBatch.resetBatchAuthPolicy()
  const afterReset = webAuthBatch.batchAuthEnv()
  assert.equal(afterReset[webAuthBatch.NO_OPEN_ENV], undefined)
})

test('runWebAuthTool spawns wrapper with batch policy, collects stdout chunks, and honors isWin32', async t => {
  resetTestState(t)

  mockState.spawnImpl = () => {
    const child = createFakeChild(true)
    queueMicrotask(() => {
      child.stdout?.emit('data', Buffer.from('hello '))
      child.stdout?.emit('data', Buffer.from('world'))
      child.emit('close', 2)
    })
    return child
  }

  const firstResult = await webAuthBatch.runWebAuthTool(
    ['owner', 'add', 'alice', 'pkg'],
    '/tmp/repo-a',
  )
  assert.deepEqual(firstResult, { code: 2, stdout: 'hello world' })
  assert.equal(mockState.spawnCalls.length, 1)
  const firstCall = mockState.spawnCalls[0]!
  assert.equal(firstCall.command, process.execPath)
  assert.equal(
    firstCall.args[0]?.endsWith(
      path.join('.vowen', 'scripts', 'npm', 'auth', 'run.mts'),
    ),
    true,
  )
  assert.deepEqual(firstCall.args.slice(1), ['owner', 'add', 'alice', 'pkg'])
  assert.equal(firstCall.options['cwd'], '/tmp/repo-a')
  assert.equal(firstCall.options['shell'], false)
  assert.deepEqual(firstCall.options['stdio'], ['ignore', 'pipe', 'inherit'])
  assert.equal(
    (firstCall.options['env'] as NodeJS.ProcessEnv)[webAuthBatch.NO_OPEN_ENV],
    undefined,
  )

  mockState.win32 = true
  mockState.spawnImpl = () => {
    const child = createFakeChild(false)
    queueMicrotask(() => {
      child.emit('close', null)
    })
    return child
  }

  const secondResult = await webAuthBatch.runWebAuthTool(
    ['trust', 'list'],
    '/tmp/repo-b',
  )
  assert.deepEqual(secondResult, { code: 0, stdout: '' })
  const secondCall = mockState.spawnCalls[1]!
  assert.equal(secondCall.options['shell'], true)
  assert.equal(
    (secondCall.options['env'] as NodeJS.ProcessEnv)[webAuthBatch.NO_OPEN_ENV],
    '1',
  )
})

test('runWebAuthTool rejects when child process emits an error', async t => {
  resetTestState(t)

  const expectedError = new Error('spawn failed')
  mockState.spawnImpl = () => {
    const child = createFakeChild(true)
    queueMicrotask(() => {
      child.emit('error', expectedError)
    })
    return child
  }

  await assert.rejects(
    () => webAuthBatch.runWebAuthTool(['access', 'get'], '/tmp/repo-c'),
    err => err === expectedError,
  )
})
