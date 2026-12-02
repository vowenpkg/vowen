import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { EventEmitter } from 'node:events'

import { CREDENTIAL_PROMPT_FAILURE } from '../../../../../../.vowen/scripts/auth/keychain/prompt/protocol.mts'
import type { CredentialPromptCoordinatorOptions } from '../../../../../../.vowen/scripts/auth/keychain/prompt/protocol.mts'

const CLIENT_MODULE_PATH = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/auth/keychain/prompt/client.mts',
    import.meta.url,
  ),
)
const CLIENT_MODULE_URL = pathToFileURL(CLIENT_MODULE_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.auth.keychain.prompt.client.mocks')

interface FakeWorker extends EventEmitter {
  readonly url: URL | string
  readonly options: Record<string, unknown>
  readonly postedMessages: Array<Record<string, unknown>>
  refCount: number
  unrefCount: number
  terminated: boolean
  postMessageImpl?: (message: Record<string, unknown>) => void
  terminateImpl?: () => Promise<number>
  postMessage: (message: Record<string, unknown>) => void
  ref: () => void
  unref: () => void
  terminate: () => Promise<number>
}

interface ClientMockState {
  defaultVowenPath: string
  workers: FakeWorker[]
  onWorkerCreated?: (worker: FakeWorker) => void
}

const mockState: ClientMockState = {
  defaultVowenPath: '/tmp/mock-default-vowen/coordinator.sock',
  workers: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = mockState

const WORKER_THREADS_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
import { EventEmitter } from 'node:events'
const state = globalThis[Symbol.for('vowen.test.auth.keychain.prompt.client.mocks')]
export class Worker extends EventEmitter {
  constructor(url, options) {
    super()
    this.url = url
    this.options = options
    this.postedMessages = []
    this.refCount = 0
    this.unrefCount = 0
    this.terminated = false
    state.workers.push(this)
    state.onWorkerCreated?.(this)
  }
  postMessage(message) {
    this.postedMessages.push(message)
    this.postMessageImpl?.(message)
  }
  ref() {
    this.refCount += 1
  }
  unref() {
    this.unrefCount += 1
  }
  async terminate() {
    this.terminated = true
    if (this.terminateImpl) {
      return await this.terminateImpl()
    }
    return 0
  }
}
`)}`

const AUTH_PATHS_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.auth.keychain.prompt.client.mocks')]
export function credentialKeychainPromptVowenPath() {
  return state.defaultVowenPath
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === CLIENT_MODULE_URL) {
      if (specifier === 'node:worker_threads') {
        return { shortCircuit: true, url: WORKER_THREADS_MOCK_URL }
      }
      if (specifier === '../../../paths/auth.mts') {
        return { shortCircuit: true, url: AUTH_PATHS_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const {
  CredentialKeychainPromptCoordinationError,
  closeCredentialKeychainPromptHosts,
  coordinateCredentialKeychainOperation,
} =
  await import('../../../../../../.vowen/scripts/auth/keychain/prompt/client.mts')

function isolatedOptions(
  suffix: string,
): CredentialPromptCoordinatorOptions & { readonly vowenPath: string } {
  const dir = path.join('/tmp', `vowen-client-${suffix}`)
  return {
    vowenPath: path.join(dir, 'coordinator.sock'),
    metadataPath: path.join(dir, 'coordinator.json'),
  }
}

test('CredentialKeychainPromptCoordinationError sets expected properties', () => {
  const defaultErr = new CredentialKeychainPromptCoordinationError()
  assert.equal(defaultErr.name, 'CredentialKeychainPromptCoordinationError')
  assert.equal(defaultErr.code, 'ERR_CREDENTIAL_PROMPT_ATTENTION')
  assert.equal(defaultErr.message, CREDENTIAL_PROMPT_FAILURE)
  assert.equal(defaultErr.retryable, false)

  const retryableErr = new CredentialKeychainPromptCoordinationError(true)
  assert.equal(retryableErr.retryable, true)
})

test('coordinateCredentialKeychainOperation enforces isolated path under VITEST env', async t => {
  const prevVitest = process.env['VITEST']
  const prevWorkerId = process.env['VITEST_WORKER_ID']
  t.after(() => {
    if (prevVitest === undefined) {
      delete process.env['VITEST']
    } else {
      process.env['VITEST'] = prevVitest
    }
    if (prevWorkerId === undefined) {
      delete process.env['VITEST_WORKER_ID']
    } else {
      process.env['VITEST_WORKER_ID'] = prevWorkerId
    }
  })

  process.env['VITEST'] = 'true'
  delete process.env['VITEST_WORKER_ID']
  await assert.rejects(
    async () =>
      await coordinateCredentialKeychainOperation('k', async () => 'ok'),
    /isolated socket path/,
  )

  delete process.env['VITEST']
  process.env['VITEST_WORKER_ID'] = '1'
  await assert.rejects(
    async () =>
      await coordinateCredentialKeychainOperation('k', async () => 'ok'),
    /isolated socket path/,
  )
})

test('coordinateCredentialKeychainOperation hashes keys, handles null mutations, reuses sessions, and tracks activity', async t => {
  t.after(async () => {
    await closeCredentialKeychainPromptHosts()
    mockState.workers.length = 0
    mockState.onWorkerCreated = undefined
  })

  const prevVitest = process.env['VITEST']
  const prevWorkerId = process.env['VITEST_WORKER_ID']
  delete process.env['VITEST']
  delete process.env['VITEST_WORKER_ID']
  t.after(() => {
    if (prevVitest !== undefined) {
      process.env['VITEST'] = prevVitest
    }
    if (prevWorkerId !== undefined) {
      process.env['VITEST_WORKER_ID'] = prevWorkerId
    }
  })

  mockState.workers.length = 0
  mockState.onWorkerCreated = worker => {
    worker.postMessageImpl = msg => {
      if (msg['type'] === 'submit') {
        worker.emit('message', { type: 'grant', id: msg['id'] })
      } else if (msg['type'] === 'complete') {
        worker.emit('message', {
          type: 'result',
          id: msg['id'],
          ok: msg['ok'],
          value: msg['value'],
        })
      }
    }
    queueMicrotask(() => {
      worker.emit('message', { type: 'ready' })
      // Second ready message exercises the already-ready branch.
      worker.emit('message', { type: 'ready' })
    })
  }

  const readResult = await coordinateCredentialKeychainOperation(
    'secret-key',
    async () => 'read-value',
  )
  assert.equal(readResult, 'read-value')
  assert.equal(mockState.workers.length, 1)
  const worker = mockState.workers[0]!
  assert.match(String(worker.postedMessages[0]?.['key']), /^[a-f0-9]{64}$/)

  // Activity messages toggle ref/unref without failing pending operations.
  worker.emit('message', { type: 'activity', active: true })
  worker.emit('message', { type: 'activity', active: false })
  // Unknown id is ignored cleanly.
  worker.emit('message', { type: 'result', id: 'unknown-id', ok: true })
  // Exit with no pending requests and readyState === 'ready' does not fail the session.
  worker.emit('exit', 0)

  // Reuses existing session for same default path and tests undefined key -> null sentinel.
  const writeResult = await coordinateCredentialKeychainOperation(
    undefined,
    async () => 42,
  )
  assert.equal(writeResult, 42)
  assert.equal(mockState.workers.length, 1)
  const secondSubmit = worker.postedMessages.find(
    m => m['type'] === 'submit' && m['key'] === null,
  )
  assert.ok(secondSubmit)
})

test('coordinateCredentialKeychainOperation propagates local operation errors and handles postMessage throw', async t => {
  t.after(async () => {
    await closeCredentialKeychainPromptHosts()
    mockState.workers.length = 0
    mockState.onWorkerCreated = undefined
  })

  const opts = isolatedOptions('local-err')
  mockState.workers.length = 0
  mockState.onWorkerCreated = worker => {
    worker.postMessageImpl = msg => {
      if (msg['type'] === 'submit') {
        worker.emit('message', { type: 'grant', id: msg['id'] })
      } else if (msg['type'] === 'complete') {
        worker.emit('message', {
          type: 'result',
          id: msg['id'],
          ok: msg['ok'],
        })
      }
    }
    queueMicrotask(() => {
      worker.emit('message', { type: 'ready' })
    })
  }

  const localBoom = new Error('keychain denied')
  await assert.rejects(
    async () =>
      await coordinateCredentialKeychainOperation(
        'k',
        async () => {
          throw localBoom
        },
        opts,
      ),
    err => err === localBoom,
  )

  // Also test when posting the failure completion throws synchronously.
  const worker = mockState.workers[0]!
  worker.postMessageImpl = msg => {
    if (msg['type'] === 'submit') {
      worker.emit('message', { type: 'grant', id: msg['id'] })
    } else if (msg['type'] === 'complete') {
      throw new Error('channel closed')
    }
  }
  const secondBoom = new Error('post failed too')
  await assert.rejects(
    async () =>
      await coordinateCredentialKeychainOperation(
        'k',
        async () => {
          throw secondBoom
        },
        opts,
      ),
    err => err === secondBoom,
  )
})

test('coordinateCredentialKeychainOperation retries once on retryable failure and surfaces second retryable failure', async t => {
  t.after(async () => {
    await closeCredentialKeychainPromptHosts()
    mockState.workers.length = 0
    mockState.onWorkerCreated = undefined
  })

  let workerIndex = 0
  mockState.workers.length = 0
  mockState.onWorkerCreated = worker => {
    const idx = workerIndex++
    worker.postMessageImpl = msg => {
      if (msg['type'] === 'submit') {
        if (idx === 0) {
          worker.emit('message', {
            type: 'result',
            id: msg['id'],
            ok: false,
            retryable: true,
          })
          return
        }
        worker.emit('message', { type: 'grant', id: msg['id'] })
      } else if (msg['type'] === 'complete') {
        worker.emit('message', {
          type: 'result',
          id: msg['id'],
          ok: true,
          value: msg['value'],
        })
      }
    }
    queueMicrotask(() => {
      worker.emit('message', { type: 'ready' })
    })
  }

  const opts = isolatedOptions('retry-ok')
  const value = await coordinateCredentialKeychainOperation(
    'k',
    async () => 'retried-success',
    opts,
  )
  assert.equal(value, 'retried-success')
  assert.equal(mockState.workers.length, 2)
  assert.equal(mockState.workers[0]?.terminated, true)

  // Now fail retryably twice in a row so retries === 1 does not retry again.
  await closeCredentialKeychainPromptHosts()
  mockState.workers.length = 0
  mockState.onWorkerCreated = worker => {
    worker.postMessageImpl = msg => {
      if (msg['type'] === 'submit') {
        worker.emit('message', {
          type: 'result',
          id: msg['id'],
          ok: false,
          retryable: true,
        })
      }
    }
    queueMicrotask(() => {
      worker.emit('message', { type: 'ready' })
    })
  }

  await assert.rejects(
    async () =>
      await coordinateCredentialKeychainOperation(
        'k',
        async () => 'never',
        isolatedOptions('retry-twice'),
      ),
    err =>
      err instanceof CredentialKeychainPromptCoordinationError &&
      err.retryable === true,
  )

  // Retry fails when failedSession.worker.terminate() rejects.
  await closeCredentialKeychainPromptHosts()
  mockState.workers.length = 0
  mockState.onWorkerCreated = worker => {
    let terminateCalls = 0
    worker.terminateImpl = async () => {
      terminateCalls += 1
      if (terminateCalls === 1) {
        return 0
      }
      throw new Error('terminate failed')
    }
    worker.postMessageImpl = msg => {
      if (msg['type'] === 'submit') {
        worker.emit('message', {
          type: 'result',
          id: msg['id'],
          ok: false,
          retryable: true,
        })
      }
    }
    queueMicrotask(() => {
      worker.emit('message', { type: 'ready' })
    })
  }

  await assert.rejects(
    async () =>
      await coordinateCredentialKeychainOperation(
        'k',
        async () => 'never',
        isolatedOptions('retry-term-err'),
      ),
    err =>
      err instanceof CredentialKeychainPromptCoordinationError &&
      err.retryable === false,
  )
})

test('session failures handle fatal, missing id, worker error, premature exit, and post-ready cancellation', async t => {
  t.after(async () => {
    await closeCredentialKeychainPromptHosts()
    mockState.workers.length = 0
    mockState.onWorkerCreated = undefined
  })

  // 1. Worker emits error before ready -> submit catch rejects pending.
  mockState.workers.length = 0
  mockState.onWorkerCreated = worker => {
    queueMicrotask(() => {
      worker.emit('error', new Error('worker crashed'))
      // Duplicate failure call is a no-op.
      worker.emit('error', new Error('worker crashed again'))
    })
  }
  await assert.rejects(
    async () =>
      await coordinateCredentialKeychainOperation(
        'k',
        async () => 'never',
        isolatedOptions('err-before-ready'),
      ),
    CredentialKeychainPromptCoordinationError,
  )

  // 2. Worker emits fatal after ready.
  mockState.workers.length = 0
  mockState.onWorkerCreated = worker => {
    worker.postMessageImpl = () => {
      worker.emit('message', { type: 'fatal' })
    }
    queueMicrotask(() => {
      worker.emit('message', { type: 'ready' })
    })
  }
  await assert.rejects(
    async () =>
      await coordinateCredentialKeychainOperation(
        'k',
        async () => 'never',
        isolatedOptions('fatal'),
      ),
    CredentialKeychainPromptCoordinationError,
  )

  // 3. Message without id triggers session failure.
  mockState.workers.length = 0
  mockState.onWorkerCreated = worker => {
    worker.postMessageImpl = () => {
      worker.emit('message', { type: 'result', ok: true })
    }
    queueMicrotask(() => {
      worker.emit('message', { type: 'ready' })
    })
  }
  await assert.rejects(
    async () =>
      await coordinateCredentialKeychainOperation(
        'k',
        async () => 'never',
        isolatedOptions('missing-id'),
      ),
    CredentialKeychainPromptCoordinationError,
  )

  // 4. Premature worker exit while starting fails session.
  mockState.workers.length = 0
  mockState.onWorkerCreated = worker => {
    queueMicrotask(() => {
      worker.emit('exit', 1)
    })
  }
  await assert.rejects(
    async () =>
      await coordinateCredentialKeychainOperation(
        'k',
        async () => 'never',
        isolatedOptions('exit-starting'),
      ),
    CredentialKeychainPromptCoordinationError,
  )

  // 5. Session failed in same tick as ready resolves -> !session.pending.has(id) branch.
  mockState.workers.length = 0
  mockState.onWorkerCreated = worker => {
    queueMicrotask(() => {
      worker.emit('message', { type: 'ready' })
      worker.emit('message', { type: 'fatal' })
    })
  }
  await assert.rejects(
    async () =>
      await coordinateCredentialKeychainOperation(
        'k',
        async () => 'never',
        isolatedOptions('ready-then-fatal'),
      ),
    CredentialKeychainPromptCoordinationError,
  )
})
