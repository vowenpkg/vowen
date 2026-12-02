import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

import { CREDENTIAL_PROMPT_FAILURE } from '../../../../../../.vowen/scripts/auth/keychain/prompt/protocol.mts'

const HOST_MODULE_URL = pathToFileURL(
  path.resolve('.vowen/scripts/auth/keychain/prompt/host.mts'),
).href

const WORKER_HARNESS_SOURCE = `
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import process from 'node:process'

const mode = process.env.VOWEN_HOST_MODE
const aliasVowen = process.env.VOWEN_ALIAS_VOWEN === '1'
const hostUrl = process.env.VOWEN_HOST_URL

if (aliasVowen) {
  Object.defineProperty(Object.prototype, 'vowen', {
    configurable: true,
    enumerable: false,
    get() {
      return this.socket
    },
  })
}

const mockSymbol = Symbol.for('vowen.test.host.worker.mocks')
const sockets = new Map()

class FakeSocket extends EventEmitter {
  constructor(targetPath) {
    super()
    this.targetPath = targetPath
    this.encoding = undefined
    this.destroyed = false
    this.ended = false
    this.written = []
  }
  setEncoding(encoding) {
    this.encoding = encoding
  }
  write(data) {
    this.written.push(data)
    const msg = JSON.parse(data.trim())
    if (msg.type === 'request') {
      sockets.set(msg.id, this)
      if (msg.id === 'req-write-fail-on-connect') {
        throw new Error('broken pipe')
      }
      if (mode === 'unpatched-runtime') {
        this.emit('data', JSON.stringify({ type: 'accepted', id: msg.id }) + '\\n')
        this.emit('data', JSON.stringify({ type: 'result', id: msg.id, ok: true, value: 'v1' }) + '\\n')
      } else if (msg.id === 'req-grant-complete') {
        this.emit('data', '{"type":"acce')
        this.emit('data', 'pted","id":"req-grant-complete"}\\n')
        this.emit('data', JSON.stringify({ type: 'grant', id: msg.id }) + '\\n')
      } else if (msg.id === 'req-complete-fail') {
        this.emit('data', JSON.stringify({ type: 'grant', id: msg.id }) + '\\n')
      } else if (msg.id === 'req-complete-write-fail') {
        this.emit('data', JSON.stringify({ type: 'grant', id: msg.id }) + '\\n')
      } else if (msg.id === 'req-orphan') {
        this.emitCloseOnDestroy = true
      } else if (msg.id === 'req-oversized') {
        this.emit('data', 'x'.repeat(1_048_577))
      } else if (msg.id === 'req-bad-frame') {
        this.emit('data', '{not-json\\n')
      } else if (msg.id === 'req-unexpected-msg') {
        this.emit('data', JSON.stringify({ type: 'request', id: msg.id, key: null }) + '\\n')
      } else if (msg.id === 'req-double-result') {
        this.emit(
          'data',
          JSON.stringify({ type: 'result', id: msg.id, ok: true }) + '\\n' +
          JSON.stringify({ type: 'result', id: msg.id, ok: true }) + '\\n' +
          JSON.stringify({ type: 'grant', id: msg.id }) + '\\n',
        )
      }
    } else if (msg.type === 'complete') {
      if (msg.id === 'req-complete-write-fail') {
        throw new Error('complete write failed')
      } else if (msg.id === 'req-grant-complete') {
        this.emit('data', JSON.stringify({ type: 'result', id: msg.id, ok: true, value: msg.value }) + '\\n')
        this.emit('data', 'ignored-after-delete\\n')
        this.emit('close')
      } else if (msg.id === 'req-complete-fail') {
        this.emit('data', JSON.stringify({ type: 'result', id: msg.id, ok: false }) + '\\n')
      }
    }
  }
  end() {
    this.ended = true
  }
  destroy() {
    this.destroyed = true
    if (this.emitCloseOnDestroy) {
      this.emitCloseOnDestroy = false
      this.emit('close')
    }
  }
}

globalThis[mockSymbol] = {
  createConnection(targetPath) {
    const socket = new FakeSocket(targetPath)
    queueMicrotask(() => {
      if (mode === 'socket-error-preconnect') {
        socket.emit('error', new Error('ECONNREFUSED'))
        return
      }
      if (mode === 'socket-close-preconnect') {
        socket.emit('close')
        return
      }
      socket.emit('connect')
      if (mode === 'socket-close-postconnect') {
        socket.emit('close')
      }
    })
    return socket
  },
  async startCoordinator(options) {
    if (mode === 'init-reject') {
      throw new Error('coordinator unavailable')
    }
    options.onActivity?.(true)
    options.onActivity?.(false)
    return true
  },
  defaultVowenPath() {
    return '/tmp/mock-host-default/coordinator.sock'
  },
}

const netMockUrl = 'data:text/javascript,' + encodeURIComponent(\`
const mocks = globalThis[Symbol.for('vowen.test.host.worker.mocks')]
export default { createConnection: mocks.createConnection }
\`)

const serverMockUrl = 'data:text/javascript,' + encodeURIComponent(\`
const mocks = globalThis[Symbol.for('vowen.test.host.worker.mocks')]
export async function startCredentialPromptCoordinator(options) {
  return await mocks.startCoordinator(options)
}
\`)

const authMockUrl = 'data:text/javascript,' + encodeURIComponent(\`
const mocks = globalThis[Symbol.for('vowen.test.host.worker.mocks')]
export function credentialKeychainPromptVowenPath() {
  return mocks.defaultVowenPath()
}
\`)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === hostUrl) {
      if (specifier === 'node:net') {
        return { shortCircuit: true, url: netMockUrl }
      }
      if (specifier === './server.mts') {
        return { shortCircuit: true, url: serverMockUrl }
      }
      if (specifier === '../../../paths/auth.mts') {
        return { shortCircuit: true, url: authMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

await import(hostUrl)
`

interface WorkerRunOptions {
  readonly harnessPath: string
  readonly mode: string
  readonly aliasVowen?: boolean
  readonly workerData?: Record<string, unknown> | undefined
  readonly script: (
    post: (msg: Record<string, unknown>) => void,
    messages: Array<Record<string, unknown>>,
    waitForMessage: (
      predicate: (msg: Record<string, unknown>) => boolean,
    ) => Promise<Record<string, unknown>>,
  ) => Promise<void>
}

async function runHostWorker(options: WorkerRunOptions): Promise<void> {
  const messages: Array<Record<string, unknown>> = []
  const waiters: Array<{
    predicate: (msg: Record<string, unknown>) => boolean
    resolve: (msg: Record<string, unknown>) => void
  }> = []

  const waitForMessage = (
    predicate: (msg: Record<string, unknown>) => boolean,
  ): Promise<Record<string, unknown>> => {
    const existing = messages.find(predicate)
    if (existing) {
      return Promise.resolve(existing)
    }
    return new Promise(resolve => {
      waiters.push({ predicate, resolve })
    })
  }

  const worker = new Worker(options.harnessPath, {
    workerData: options.workerData,
    env: {
      ...process.env,
      VOWEN_HOST_MODE: options.mode,
      VOWEN_ALIAS_VOWEN: options.aliasVowen ? '1' : '0',
      VOWEN_HOST_URL: HOST_MODULE_URL,
    },
  })

  worker.on('message', (msg: Record<string, unknown>) => {
    messages.push(msg)
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index]!
      if (waiter.predicate(msg)) {
        waiters.splice(index, 1)
        waiter.resolve(msg)
      }
    }
  })

  const post = (msg: Record<string, unknown>): void => {
    worker.postMessage(msg, [])
  }

  try {
    await options.script(post, messages, waitForMessage)
  } finally {
    await worker.terminate()
  }
}

test('importing host.mts outside a worker thread rejects with CREDENTIAL_PROMPT_FAILURE', async () => {
  await assert.rejects(
    async () =>
      await import('../../../../../../.vowen/scripts/auth/keychain/prompt/host.mts'),
    new Error(CREDENTIAL_PROMPT_FAILURE),
  )
})

test('host.mts handles coordinator startup failure and ignores commands after stopping', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-host-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const harnessPath = path.join(dir, 'harness.mjs')
  writeFileSync(harnessPath, WORKER_HARNESS_SOURCE, 'utf8')

  await runHostWorker({
    harnessPath,
    mode: 'init-reject',
    workerData: { vowenPath: path.join(dir, 'coordinator.sock') },
    script: async (post, messages, waitForMessage) => {
      const fatal = await waitForMessage(m => m['type'] === 'fatal')
      assert.equal(fatal['error'], CREDENTIAL_PROMPT_FAILURE)
      post({ type: 'submit', id: 'ignored-after-stop' })
      await new Promise(resolve => setTimeout(resolve, 20))
      assert.equal(messages.filter(m => m['type'] === 'result').length, 0)
    },
  })
})

test('host.mts exercises unpatched runtime paths (unknown complete id and post-result end)', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-host-unpatched-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const harnessPath = path.join(dir, 'harness.mjs')
  writeFileSync(harnessPath, WORKER_HARNESS_SOURCE, 'utf8')

  await runHostWorker({
    harnessPath,
    mode: 'unpatched-runtime',
    workerData: { vowenPath: path.join(dir, 'coordinator.sock') },
    script: async (post, _messages, waitForMessage) => {
      await waitForMessage(m => m['type'] === 'ready')

      post({ type: 'complete', id: 'unknown-req', ok: true })
      const unknownRes = await waitForMessage(
        m => m['type'] === 'result' && m['id'] === 'unknown-req',
      )
      assert.equal(unknownRes['ok'], false)

      post({
        type: 'submit',
        id: 'req-unpatched',
        key: 'secret-k',
      })
      const okRes = await waitForMessage(
        m =>
          m['type'] === 'result' &&
          m['id'] === 'req-unpatched' &&
          m['ok'] === true,
      )
      assert.equal(okRes['value'], 'v1')

      const fatal = await waitForMessage(m => m['type'] === 'fatal')
      assert.equal(fatal['error'], CREDENTIAL_PROMPT_FAILURE)
    },
  })
})

test('host.mts handles full grant/complete/result lifecycle and cleans up active requests on fatal stop', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-host-full-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const harnessPath = path.join(dir, 'harness.mjs')
  writeFileSync(harnessPath, WORKER_HARNESS_SOURCE, 'utf8')

  await runHostWorker({
    harnessPath,
    mode: 'full-flow',
    aliasVowen: true,
    script: async (post, messages, waitForMessage) => {
      await waitForMessage(m => m['type'] === 'ready')
      assert.ok(
        messages.some(m => m['type'] === 'activity' && m['active'] === true),
      )
      assert.ok(
        messages.some(m => m['type'] === 'activity' && m['active'] === false),
      )

      post({
        type: 'submit',
        id: 'req-grant-complete',
        key: 'hash-key',
      })
      await waitForMessage(
        m => m['type'] === 'grant' && m['id'] === 'req-grant-complete',
      )
      post({
        type: 'complete',
        id: 'req-grant-complete',
        ok: true,
        value: { token: 'abc' },
      })
      const grantRes = await waitForMessage(
        m => m['type'] === 'result' && m['id'] === 'req-grant-complete',
      )
      assert.equal(grantRes['ok'], true)
      assert.deepEqual(grantRes['value'], { token: 'abc' })

      // Test complete with ok: false and result without value field.
      post({ type: 'submit', id: 'req-complete-fail' })
      await waitForMessage(
        m => m['type'] === 'grant' && m['id'] === 'req-complete-fail',
      )
      post({
        type: 'complete',
        id: 'req-complete-fail',
        ok: false,
      })
      const failRes = await waitForMessage(
        m => m['type'] === 'result' && m['id'] === 'req-complete-fail',
      )
      assert.equal(failRes['ok'], false)
      assert.equal(Object.hasOwn(failRes, 'value'), false)

      // Leave an active request pending, then fail another on connect write so stopCredentialPromptHost cleans up pending requests.
      post({ type: 'submit', id: 'req-orphan', key: 'k' })
      await new Promise(resolve => setTimeout(resolve, 20))
      post({
        type: 'submit',
        id: 'req-write-fail-on-connect',
        key: 'k2',
      })

      const orphanRes = await waitForMessage(
        m => m['type'] === 'result' && m['id'] === 'req-orphan',
      )
      assert.equal(orphanRes['ok'], false)
      assert.equal(orphanRes['error'], CREDENTIAL_PROMPT_FAILURE)
      await waitForMessage(m => m['type'] === 'fatal')
    },
  })
})

test('host.mts handles frame errors, unexpected messages, duplicate frames, and socket error/close states', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-host-edges-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const harnessPath = path.join(dir, 'harness.mjs')
  writeFileSync(harnessPath, WORKER_HARNESS_SOURCE, 'utf8')

  const failureCases: Array<{
    mode: string
    requestId: string
    expectedRetryable: boolean
  }> = [
    {
      mode: 'oversized-frame',
      requestId: 'req-oversized',
      expectedRetryable: false,
    },
    { mode: 'bad-frame', requestId: 'req-bad-frame', expectedRetryable: false },
    {
      mode: 'unexpected-msg',
      requestId: 'req-unexpected-msg',
      expectedRetryable: false,
    },
    {
      mode: 'socket-error-preconnect',
      requestId: 'req-err-pre',
      expectedRetryable: false,
    },
    {
      mode: 'socket-close-preconnect',
      requestId: 'req-close-pre',
      expectedRetryable: true,
    },
    {
      mode: 'socket-close-postconnect',
      requestId: 'req-close-post',
      expectedRetryable: false,
    },
  ]

  for (const testCase of failureCases) {
    await runHostWorker({
      harnessPath,
      mode: testCase.mode,
      aliasVowen: true,
      workerData: { vowenPath: path.join(dir, `${testCase.mode}.sock`) },
      script: async (post, _messages, waitForMessage) => {
        await waitForMessage(m => m['type'] === 'ready')
        post({
          type: 'submit',
          id: testCase.requestId,
          key: 'k',
        })
        const res = await waitForMessage(
          m => m['type'] === 'result' && m['id'] === testCase.requestId,
        )
        assert.equal(res['ok'], false)
        assert.equal(res['retryable'], testCase.expectedRetryable)
        await waitForMessage(m => m['type'] === 'fatal')
      },
    })
  }

  await runHostWorker({
    harnessPath,
    mode: 'complete-write-fail',
    aliasVowen: true,
    workerData: { vowenPath: path.join(dir, 'complete-write-fail.sock') },
    script: async (post, _messages, waitForMessage) => {
      await waitForMessage(m => m['type'] === 'ready')
      post({
        type: 'submit',
        id: 'req-complete-write-fail',
        key: 'k',
      })
      await waitForMessage(
        m => m['type'] === 'grant' && m['id'] === 'req-complete-write-fail',
      )
      post({
        type: 'complete',
        id: 'req-complete-write-fail',
        ok: true,
        value: 'x',
      })
      const res = await waitForMessage(
        m => m['type'] === 'result' && m['id'] === 'req-complete-write-fail',
      )
      assert.equal(res['ok'], false)
      await waitForMessage(m => m['type'] === 'fatal')
    },
  })

  await runHostWorker({
    harnessPath,
    mode: 'double-result',
    aliasVowen: true,
    workerData: { vowenPath: path.join(dir, 'double.sock') },
    script: async (post, _messages, waitForMessage) => {
      await waitForMessage(m => m['type'] === 'ready')
      post({
        type: 'submit',
        id: 'req-double-result',
        key: 'k',
      })
      const res = await waitForMessage(
        m => m['type'] === 'result' && m['id'] === 'req-double-result',
      )
      assert.equal(res['ok'], true)
    },
  })
})
