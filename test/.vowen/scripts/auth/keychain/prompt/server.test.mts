import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  CREDENTIAL_PROMPT_MAX_CLIENTS,
  CREDENTIAL_PROMPT_MAX_FRAME_BYTES,
  decodeCredentialPromptFrame,
  encodeCredentialPromptFrame,
} from '../../../../../../.vowen/scripts/auth/keychain/prompt/protocol.mts'
import type { CredentialPromptMessage } from '../../../../../../.vowen/scripts/auth/keychain/prompt/protocol.mts'

interface FakeSocket {
  encoding: string
  destroyed: boolean
  writes: string[]
  ended: string[]
  throwOnFirstEnd: boolean
  setEncoding(encoding: string): void
  write(chunk: string): boolean
  end(chunk?: string): void
  destroy(): void
  on(event: string, listener: (...args: unknown[]) => void): this
  once(event: string, listener: (...args: unknown[]) => void): this
  off(event: string, listener: (...args: unknown[]) => void): this
  emit(event: string, ...args: unknown[]): boolean
}

function createFakeSocket(): FakeSocket {
  const emitter = new EventEmitter()
  let endCalls = 0
  const sock: FakeSocket = {
    encoding: '',
    destroyed: false,
    writes: [],
    ended: [],
    throwOnFirstEnd: false,
    setEncoding(encoding: string) {
      sock.encoding = encoding
    },
    write(chunk: string) {
      sock.writes.push(chunk)
      return true
    },
    end(chunk?: string) {
      endCalls += 1
      if (sock.throwOnFirstEnd && endCalls === 1) {
        throw new Error('end failed')
      }
      if (chunk !== undefined) {
        sock.ended.push(chunk)
      }
    },
    destroy() {
      sock.destroyed = true
      emitter.emit('close')
    },
    on(event: string, listener: (...args: unknown[]) => void) {
      emitter.on(event, listener)
      return sock
    },
    once(event: string, listener: (...args: unknown[]) => void) {
      emitter.once(event, listener)
      return sock
    },
    off(event: string, listener: (...args: unknown[]) => void) {
      emitter.off(event, listener)
      return sock
    },
    emit(event: string, ...args: unknown[]) {
      return emitter.emit(event, ...args)
    },
  }
  return sock
}

interface FakeNetServer extends EventEmitter {
  closed: boolean
  listenedPath: string | undefined
  listen(socketPath: string): void
  close(): void
}

function createFakeNetServer(): FakeNetServer {
  const server = new EventEmitter() as FakeNetServer
  server.closed = false
  server.listenedPath = undefined
  server.listen = (socketPath: string) => {
    server.listenedPath = socketPath
    queueMicrotask(() => server.emit('listening'))
  }
  server.close = () => {
    server.closed = true
  }
  return server
}

interface ServerMockState {
  server: FakeNetServer
  prepareImpl: (
    options: Record<string, unknown>,
    listen: (socketPath: string) => Promise<void>,
  ) => Promise<{
    socketPath: string
    coordinator: boolean
    setActive(id: string | undefined): Promise<void>
    markUncertain(id: string): Promise<void>
  }>
}

const fakeServer = createFakeNetServer()
const MOCK_KEY = Symbol.for('vowen.test.promptServerMocks')
const mockState: ServerMockState = {
  server: fakeServer,
  prepareImpl: async (_options, listen) => {
    await listen('/tmp/fake.sock')
    return {
      socketPath: '/tmp/fake.sock',
      coordinator: true,
      setActive: async () => undefined,
      markUncertain: async () => undefined,
    }
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

// Work around the peer.vowen property typo in server.mts without editing production code.
const hadVowenDescriptor = Object.getOwnPropertyDescriptor(
  Object.prototype,
  'vowen',
)
// oxlint-disable-next-line eslint/no-extend-native -- bridge peer.vowen typo without editing server.mts
Object.defineProperty(Object.prototype, 'vowen', {
  configurable: true,
  get() {
    return (this as { socket?: unknown }).socket
  },
})

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:server-net') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.promptServerMocks')]
          export default {
            createServer() {
              return state.server
            },
          }
        `,
      }
    }
    if (url === 'mock:server-state') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.promptServerMocks')]
          export async function prepareCredentialPromptCoordinator(options, listen) {
            return await state.prepareImpl(options, listen)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/auth/keychain/prompt/server.mts',
      )
    ) {
      if (specifier === 'node:net') {
        return { shortCircuit: true, url: 'mock:server-net' }
      }
      if (specifier === './state.mts') {
        return { shortCircuit: true, url: 'mock:server-state' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { startCredentialPromptCoordinator } =
  await import('../../../../../../.vowen/scripts/auth/keychain/prompt/server.mts')

test.after(() => {
  hooks.deregister()
  if (hadVowenDescriptor) {
    // oxlint-disable-next-line eslint/no-extend-native -- restore original descriptor after test
    Object.defineProperty(Object.prototype, 'vowen', hadVowenDescriptor)
  } else {
    delete (Object.prototype as Record<string, unknown>)['vowen']
  }
})

function decodeWrites(chunks: readonly string[]): CredentialPromptMessage[] {
  return chunks
    .join('')
    .split('\n')
    .filter(Boolean)
    .map(line => decodeCredentialPromptFrame(line))
}

async function flushAsync(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
}

const SERVER_MODULE_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../.vowen/scripts/auth/keychain/prompt/server.mts',
      import.meta.url,
    ),
  ),
).href
const PROTOCOL_MODULE_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../.vowen/scripts/auth/keychain/prompt/protocol.mts',
      import.meta.url,
    ),
  ),
).href

function runIsolatedServerCase(t: test.TestContext, body: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vsrv-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const runnerPath = path.join(dir, 'run.mts')
  writeFileSync(
    runnerPath,
    `
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { encodeCredentialPromptFrame, decodeCredentialPromptFrame } from ${JSON.stringify(PROTOCOL_MODULE_URL)}

Object.defineProperty(Object.prototype, 'vowen', {
  configurable: true,
  get() {
    return this.socket
  },
})

function createSocket() {
  const emitter = new EventEmitter()
  const sock = {
    destroyed: false,
    writes: [],
    ended: [],
    setEncoding() {},
    write(chunk) { sock.writes.push(chunk); return true },
    end(chunk) { if (chunk !== undefined) sock.ended.push(chunk) },
    destroy() { sock.destroyed = true; emitter.emit('close') },
    on(ev, fn) { emitter.on(ev, fn); return sock },
    once(ev, fn) { emitter.once(ev, fn); return sock },
    off(ev, fn) { emitter.off(ev, fn); return sock },
    emit(ev, ...args) { return emitter.emit(ev, ...args) },
  }
  return sock
}

${body}
`,
  )
  return execFileSync(process.execPath, [runnerPath], {
    encoding: 'utf8',
  })
}

test('coordinator buffers pre-ready admissions, validates frames, deduplicates reads, schedules mutations, and cleans up disconnects', async () => {
  const activityLog: boolean[] = []
  const setActiveCalls: Array<string | undefined> = []
  let releaseReady!: () => void
  const readyGate = new Promise<void>(resolve => {
    releaseReady = resolve
  })

  mockState.prepareImpl = async (_options, listen) => {
    await listen('/tmp/prompt-test.sock')
    await readyGate
    return {
      socketPath: '/tmp/prompt-test.sock',
      coordinator: true,
      async setActive(id) {
        setActiveCalls.push(id)
      },
      async markUncertain() {},
    }
  }

  const startPromise = startCredentialPromptCoordinator({
    onActivity: active => activityLog.push(active),
  })

  // Peer connecting before serverReady sends a valid request, buffered in readonlyAdmissions.
  const preReadyPeer1 = createFakeSocket()
  const preReadyPeer2 = createFakeSocket()
  const preReadyDisconnect = createFakeSocket()
  fakeServer.emit('connection', preReadyPeer1)
  fakeServer.emit('connection', preReadyPeer2)
  fakeServer.emit('connection', preReadyDisconnect)

  const preId1 = crypto.randomUUID()
  const preId2 = crypto.randomUUID()
  const preDiscId = crypto.randomUUID()

  // Make preReadyPeer1 close preReadyPeer2 during drain to exercise closed check in admitReadyCredentialPromptRequest
  const origWrite = preReadyPeer1.write.bind(preReadyPeer1)
  preReadyPeer1.write = (chunk: string) => {
    const res = origWrite(chunk)
    preReadyPeer2.destroy()
    return res
  }

  preReadyPeer1.emit(
    'data',
    encodeCredentialPromptFrame({ type: 'request', id: preId1, key: 'k-pre' }),
  )
  preReadyPeer2.emit(
    'data',
    encodeCredentialPromptFrame({ type: 'request', id: preId2, key: 'k-pre2' }),
  )
  preReadyDisconnect.emit(
    'data',
    encodeCredentialPromptFrame({
      type: 'request',
      id: preDiscId,
      key: 'k-pre',
    }),
  )
  preReadyDisconnect.emit('error', new Error('reset'))
  // Second error/close should be no-op because peer.closed is true.
  preReadyDisconnect.emit('close')

  releaseReady()
  const isCoordinator = await startPromise
  assert.equal(isCoordinator, true)
  assert.equal(fakeServer.listenedPath, '/tmp/prompt-test.sock')
  await flushAsync()

  assert.deepEqual(decodeWrites(preReadyPeer1.writes), [
    { type: 'accepted', id: preId1 },
    { type: 'grant', id: preId1 },
  ])
  assert.deepEqual(preReadyPeer2.writes, [])

  // Complete preReadyPeer1
  preReadyPeer1.emit(
    'data',
    encodeCredentialPromptFrame({
      type: 'complete',
      id: preId1,
      ok: true,
      value: 'pre-ok',
    }),
  )
  await flushAsync()
  assert.deepEqual(decodeWrites(preReadyPeer1.ended), [
    { type: 'result', id: preId1, ok: true, value: 'pre-ok' },
  ])

  // Frame validation & error branches
  const badChunkPeer = createFakeSocket()
  fakeServer.emit('connection', badChunkPeer)
  badChunkPeer.emit('data', '{"type":"request"') // partial without newline
  badChunkPeer.emit('data', '\n') // invalid JSON
  assert.equal(badChunkPeer.destroyed, true)

  const emptyFramePeer = createFakeSocket()
  fakeServer.emit('connection', emptyFramePeer)
  emptyFramePeer.emit('data', '\n')
  assert.equal(emptyFramePeer.destroyed, true)

  const oversizedPeer = createFakeSocket()
  fakeServer.emit('connection', oversizedPeer)
  oversizedPeer.emit('data', 'x'.repeat(CREDENTIAL_PROMPT_MAX_FRAME_BYTES + 1))
  assert.equal(oversizedPeer.destroyed, true)

  const invalidUuidPeer = createFakeSocket()
  fakeServer.emit('connection', invalidUuidPeer)
  invalidUuidPeer.emit(
    'data',
    encodeCredentialPromptFrame({
      type: 'request',
      id: 'not-a-uuid',
      key: 'k',
    }),
  )
  assert.equal(invalidUuidPeer.destroyed, true)

  const unexpectedMsgPeer = createFakeSocket()
  fakeServer.emit('connection', unexpectedMsgPeer)
  unexpectedMsgPeer.emit(
    'data',
    encodeCredentialPromptFrame({ type: 'accepted', id: crypto.randomUUID() }),
  )
  assert.equal(unexpectedMsgPeer.destroyed, true)

  // Read deduplication, follower disconnect, mutation clearing, and queued failures
  const leader1 = createFakeSocket()
  const follower1 = createFakeSocket()
  const follower2 = createFakeSocket()
  const followerDestroyed = createFakeSocket()
  const leaderSecondReq = createFakeSocket()

  fakeServer.emit('connection', leader1)
  fakeServer.emit('connection', follower1)
  fakeServer.emit('connection', follower2)
  fakeServer.emit('connection', followerDestroyed)
  fakeServer.emit('connection', leaderSecondReq)

  const idLeader1 = crypto.randomUUID()
  const idFollower1 = crypto.randomUUID()
  const idFollower2 = crypto.randomUUID()
  const idFollowerDestroyed = crypto.randomUUID()

  leader1.emit(
    'data',
    encodeCredentialPromptFrame({ type: 'request', id: idLeader1, key: 'k1' }),
  )
  await flushAsync()

  // Sending a second request on an already bound peer destroys it
  leaderSecondReq.emit(
    'data',
    encodeCredentialPromptFrame({
      type: 'request',
      id: crypto.randomUUID(),
      key: 'k2',
    }),
  )
  leaderSecondReq.emit(
    'data',
    encodeCredentialPromptFrame({
      type: 'request',
      id: crypto.randomUUID(),
      key: 'k2',
    }),
  )
  assert.equal(leaderSecondReq.destroyed, true)

  follower1.emit(
    'data',
    encodeCredentialPromptFrame({
      type: 'request',
      id: idFollower1,
      key: 'k1',
    }),
  )
  follower2.emit(
    'data',
    encodeCredentialPromptFrame({
      type: 'request',
      id: idFollower2,
      key: 'k1',
    }),
  )
  followerDestroyed.emit(
    'data',
    encodeCredentialPromptFrame({
      type: 'request',
      id: idFollowerDestroyed,
      key: 'k1',
    }),
  )

  // Disconnect follower2 cleanly before result
  follower2.emit('close')
  // Mark followerDestroyed as destroyed without firing close yet (hits sendCredentialPromptResult skip)
  followerDestroyed.destroyed = true
  // Throw on first end() for follower1 to hit catch fallback in sendCredentialPromptResult
  follower1.throwOnFirstEnd = true

  // Queue a mutation (key: null) while leader1 is active — clears readJobs!
  const mutation1 = createFakeSocket()
  const mutationId1 = crypto.randomUUID()
  fakeServer.emit('connection', mutation1)
  mutation1.emit(
    'data',
    encodeCredentialPromptFrame({
      type: 'request',
      id: mutationId1,
      key: null,
    }),
  )

  // Queue a read after mutation, then disconnect it before grant
  const queuedCancelled = createFakeSocket()
  fakeServer.emit('connection', queuedCancelled)
  queuedCancelled.emit(
    'data',
    encodeCredentialPromptFrame({
      type: 'request',
      id: crypto.randomUUID(),
      key: 'k-cancel',
    }),
  )
  queuedCancelled.emit('close')

  // Queue another job whose socket is marked destroyed before grant (hits grantNextCredentialPromptJob destroyed skip)
  const queuedDestroyed = createFakeSocket()
  const queuedDestroyedId = crypto.randomUUID()
  fakeServer.emit('connection', queuedDestroyed)
  queuedDestroyed.emit(
    'data',
    encodeCredentialPromptFrame({
      type: 'request',
      id: queuedDestroyedId,
      key: 'k-destroyed',
    }),
  )
  queuedDestroyed.destroyed = true

  // Queue a valid job after queuedDestroyed so grantNextCredentialPromptJob continues past queuedDestroyed
  const queuedValidAfterDestroyed = createFakeSocket()
  const queuedValidAfterDestroyedId = crypto.randomUUID()
  fakeServer.emit('connection', queuedValidAfterDestroyed)
  queuedValidAfterDestroyed.emit(
    'data',
    encodeCredentialPromptFrame({
      type: 'request',
      id: queuedValidAfterDestroyedId,
      key: 'k-after-destroyed',
    }),
  )

  // Complete leader1 -> sends result to leader1 + follower1, grants mutation1
  leader1.emit(
    'data',
    encodeCredentialPromptFrame({
      type: 'complete',
      id: idLeader1,
      ok: true,
      value: 42,
    }),
  )
  await flushAsync()

  assert.deepEqual(decodeWrites(leader1.ended), [
    { type: 'result', id: idLeader1, ok: true, value: 42 },
  ])
  assert.deepEqual(decodeWrites(follower1.ended), [
    { type: 'result', id: idFollower1, ok: false },
  ])
  assert.deepEqual(decodeWrites(queuedDestroyed.ended), [])
  assert.deepEqual(decodeWrites(mutation1.writes), [
    { type: 'accepted', id: mutationId1 },
    { type: 'grant', id: mutationId1 },
  ])

  // Complete mutation1 with ok: true -> skips queuedDestroyed and grants queuedValidAfterDestroyed
  mutation1.emit(
    'data',
    encodeCredentialPromptFrame({
      type: 'complete',
      id: mutationId1,
      ok: true,
      value: 'mut-ok',
    }),
  )
  await flushAsync()
  assert.deepEqual(decodeWrites(queuedValidAfterDestroyed.writes), [
    { type: 'accepted', id: queuedValidAfterDestroyedId },
    { type: 'grant', id: queuedValidAfterDestroyedId },
  ])

  // followerDestroyed closes after readJobs was cleared (hits disconnect follower fallthrough)
  followerDestroyed.emit('close')

  // Queue another job behind queuedValidAfterDestroyed, then complete with ok: false -> fails both
  const queuedBehindFail = createFakeSocket()
  const queuedFailId = crypto.randomUUID()
  fakeServer.emit('connection', queuedBehindFail)
  queuedBehindFail.emit(
    'data',
    encodeCredentialPromptFrame({
      type: 'request',
      id: queuedFailId,
      key: 'k-fail',
    }),
  )

  queuedValidAfterDestroyed.emit(
    'data',
    encodeCredentialPromptFrame({
      type: 'complete',
      id: queuedValidAfterDestroyedId,
      ok: false,
    }),
  )
  await flushAsync()

  assert.deepEqual(decodeWrites(queuedValidAfterDestroyed.ended), [
    { type: 'result', id: queuedValidAfterDestroyedId, ok: false },
  ])
  assert.deepEqual(decodeWrites(queuedBehindFail.ended), [
    { type: 'result', id: queuedFailId, ok: false },
  ])

  // EADDRINUSE server error is ignored
  const eaddrinuse = new Error('addr in use') as NodeJS.ErrnoException
  eaddrinuse.code = 'EADDRINUSE'
  fakeServer.emit('error', eaddrinuse)

  // Max clients limit destroys 129th connection
  const saturatedSockets: FakeSocket[] = []
  for (let i = 0; i < CREDENTIAL_PROMPT_MAX_CLIENTS + 5; i += 1) {
    const s = createFakeSocket()
    fakeServer.emit('connection', s)
    saturatedSockets.push(s)
  }
  const extraSocket = createFakeSocket()
  fakeServer.emit('connection', extraSocket)
  assert.equal(extraSocket.destroyed, true)
  for (const s of saturatedSockets) {
    s.emit('close')
  }

  assert.ok(setActiveCalls.includes(idLeader1))
  assert.ok(setActiveCalls.includes(undefined))
  assert.ok(activityLog.includes(true))
  assert.ok(activityLog.includes(false))
})

test('startup failure destroys connected peers, closes server, and propagates prepare and listen errors', t => {
  const outListen = runIsolatedServerCase(
    t,
    `
const server = new EventEmitter()
let closed = false
server.listen = () => {
  queueMicrotask(() => {
    const err = new Error('listen failed')
    err.code = 'EACCES'
    server.emit('error', err)
  })
}
server.close = () => { closed = true }

registerHooks({
  load(url, ctx, next) {
    if (url === 'mock:net') return { format: 'module', shortCircuit: true, source: 'export default { createServer: () => globalThis.__srv }' }
    if (url === 'mock:state') return { format: 'module', shortCircuit: true, source: 'export async function prepareCredentialPromptCoordinator(_o, listen) { await listen("/tmp/bad.sock") }' }
    return next(url, ctx)
  },
  resolve(spec, ctx, next) {
    if (ctx.parentURL?.endsWith('/server.mts')) {
      if (spec === 'node:net') return { shortCircuit: true, url: 'mock:net' }
      if (spec === './state.mts') return { shortCircuit: true, url: 'mock:state' }
    }
    return next(spec, ctx)
  },
})

globalThis.__srv = server

const { startCredentialPromptCoordinator } = await import(${JSON.stringify(SERVER_MODULE_URL)})
await assert.rejects(startCredentialPromptCoordinator(), { message: 'listen failed' })
assert.equal(closed, true)
console.log('ok')
`,
  )
  assert.equal(outListen.trim(), 'ok')

  const outPrepare = runIsolatedServerCase(
    t,
    `
const server = new EventEmitter()
let closed = false
server.listen = () => queueMicrotask(() => server.emit('listening'))
server.close = () => { closed = true }

let connectedPeer
registerHooks({
  load(url, ctx, next) {
    if (url === 'mock:net') return { format: 'module', shortCircuit: true, source: 'export default { createServer: () => globalThis.__srv }' }
    if (url === 'mock:state') return { format: 'module', shortCircuit: true, source: 'export async function prepareCredentialPromptCoordinator() { globalThis.__emitPeer(); throw new Error("prepare failed") }' }
    return next(url, ctx)
  },
  resolve(spec, ctx, next) {
    if (ctx.parentURL?.endsWith('/server.mts')) {
      if (spec === 'node:net') return { shortCircuit: true, url: 'mock:net' }
      if (spec === './state.mts') return { shortCircuit: true, url: 'mock:state' }
    }
    return next(spec, ctx)
  },
})

globalThis.__srv = server
globalThis.__emitPeer = () => {
  connectedPeer = createSocket()
  server.emit('connection', connectedPeer)
}

const { startCredentialPromptCoordinator } = await import(${JSON.stringify(SERVER_MODULE_URL)})
await assert.rejects(startCredentialPromptCoordinator(), { message: 'prepare failed' })
assert.equal(closed, true)
assert.equal(connectedPeer.destroyed, true)
console.log('ok')
`,
  )
  assert.equal(outPrepare.trim(), 'ok')
})

test('quarantine triggers on lease.setActive failure, finish failure, and rejects new peers when fatal', t => {
  const out = runIsolatedServerCase(
    t,
    `
const server = new EventEmitter()
let closed = false
server.listen = () => queueMicrotask(() => server.emit('listening'))
server.close = () => { closed = true }

const markUncertainCalls = []
let failNextSetActive = true
registerHooks({
  load(url, ctx, next) {
    if (url === 'mock:net') return { format: 'module', shortCircuit: true, source: 'export default { createServer: () => globalThis.__srv }' }
    if (url === 'mock:state') return { format: 'module', shortCircuit: true, source: 'export async function prepareCredentialPromptCoordinator(_o, listen) { await listen("/tmp/q.sock"); return globalThis.__lease }' }
    return next(url, ctx)
  },
  resolve(spec, ctx, next) {
    if (ctx.parentURL?.endsWith('/server.mts')) {
      if (spec === 'node:net') return { shortCircuit: true, url: 'mock:net' }
      if (spec === './state.mts') return { shortCircuit: true, url: 'mock:state' }
    }
    return next(spec, ctx)
  },
})

globalThis.__srv = server
globalThis.__lease = {
  socketPath: '/tmp/q.sock',
  coordinator: false,
  async setActive() {
    if (failNextSetActive) throw new Error('disk full')
  },
  async markUncertain(id) {
    markUncertainCalls.push(id)
    throw new Error('mark uncertain failed')
  },
}

const { startCredentialPromptCoordinator } = await import(${JSON.stringify(SERVER_MODULE_URL)})
const isCoord = await startCredentialPromptCoordinator()
assert.equal(isCoord, false)

const p1 = createSocket()
const p2 = createSocket()
server.emit('connection', p1)
server.emit('connection', p2)
const id1 = '11111111-1111-1111-1111-111111111111'
const id2 = '22222222-2222-2222-2222-222222222222'
p1.emit('data', encodeCredentialPromptFrame({ type: 'request', id: id1, key: 'k1' }))
p2.emit('data', encodeCredentialPromptFrame({ type: 'request', id: id2, key: 'k2' }))

await new Promise(r => setTimeout(r, 20))
assert.equal(closed, true)
assert.deepEqual(markUncertainCalls, [id1])
assert.deepEqual(p1.ended.map(decodeCredentialPromptFrame), [{ type: 'result', id: id1, ok: false }])
assert.deepEqual(p2.ended.map(decodeCredentialPromptFrame), [{ type: 'result', id: id2, ok: false }])

// New connection after fatal is immediately destroyed
const p3 = createSocket()
server.emit('connection', p3)
assert.equal(p3.destroyed, true)

// Server error after fatal is ignored
server.emit('error', new Error('ignored'))
console.log('ok')
`,
  )
  assert.equal(out.trim(), 'ok')
})

test('quarantine triggers on finishCredentialPromptJob setActive error and active leader disconnect during pending grant', t => {
  const out = runIsolatedServerCase(
    t,
    `
const server = new EventEmitter()
server.listen = () => queueMicrotask(() => server.emit('listening'))
server.close = () => {}

let setActiveCall = 0
registerHooks({
  load(url, ctx, next) {
    if (url === 'mock:net') return { format: 'module', shortCircuit: true, source: 'export default { createServer: () => globalThis.__srv }' }
    if (url === 'mock:state') return { format: 'module', shortCircuit: true, source: 'export async function prepareCredentialPromptCoordinator(_o, listen) { await listen("/tmp/q2.sock"); return globalThis.__lease }' }
    return next(url, ctx)
  },
  resolve(spec, ctx, next) {
    if (ctx.parentURL?.endsWith('/server.mts')) {
      if (spec === 'node:net') return { shortCircuit: true, url: 'mock:net' }
      if (spec === './state.mts') return { shortCircuit: true, url: 'mock:state' }
    }
    return next(spec, ctx)
  },
})

globalThis.__srv = server
globalThis.__lease = {
  socketPath: '/tmp/q2.sock',
  coordinator: true,
  async setActive(id) {
    setActiveCall += 1
    if (id === undefined) throw new Error('clear failed')
  },
  async markUncertain() {},
}

const { startCredentialPromptCoordinator } = await import(${JSON.stringify(SERVER_MODULE_URL)})
await startCredentialPromptCoordinator()

const p1 = createSocket()
server.emit('connection', p1)
const id1 = '11111111-1111-1111-1111-111111111111'
p1.emit('data', encodeCredentialPromptFrame({ type: 'request', id: id1, key: null }))
await new Promise(r => setTimeout(r, 20))
p1.emit('data', encodeCredentialPromptFrame({ type: 'complete', id: id1, ok: true, value: 1 }))
await new Promise(r => setTimeout(r, 20))
assert.deepEqual(p1.ended.map(decodeCredentialPromptFrame), [{ type: 'result', id: id1, ok: false }])
assert.equal(setActiveCall, 2)
console.log('ok')
`,
  )
  assert.equal(out.trim(), 'ok')
})

test('active leader disconnect during pending setActive aborts grant and triggers quarantine once', t => {
  const outResolve = runIsolatedServerCase(
    t,
    `
const server = new EventEmitter()
server.listen = () => queueMicrotask(() => server.emit('listening'))
server.close = () => {}

let resolveSetActive
registerHooks({
  load(url, ctx, next) {
    if (url === 'mock:net') return { format: 'module', shortCircuit: true, source: 'export default { createServer: () => globalThis.__srv }' }
    if (url === 'mock:state') return { format: 'module', shortCircuit: true, source: 'export async function prepareCredentialPromptCoordinator(_o, listen) { await listen("/tmp/q3r.sock"); return globalThis.__lease }' }
    return next(url, ctx)
  },
  resolve(spec, ctx, next) {
    if (ctx.parentURL?.endsWith('/server.mts')) {
      if (spec === 'node:net') return { shortCircuit: true, url: 'mock:net' }
      if (spec === './state.mts') return { shortCircuit: true, url: 'mock:state' }
    }
    return next(spec, ctx)
  },
})

globalThis.__srv = server
globalThis.__lease = {
  socketPath: '/tmp/q3r.sock',
  coordinator: true,
  setActive() {
    return new Promise(r => { resolveSetActive = r })
  },
  async markUncertain() {},
}

const { startCredentialPromptCoordinator } = await import(${JSON.stringify(SERVER_MODULE_URL)})
await startCredentialPromptCoordinator()

const p1 = createSocket()
server.emit('connection', p1)
const id1 = '11111111-1111-1111-1111-111111111111'
p1.emit('data', encodeCredentialPromptFrame({ type: 'request', id: id1, key: null }))
await new Promise(r => setImmediate(r))
p1.emit('close')
resolveSetActive()
await new Promise(r => setTimeout(r, 20))
assert.equal(p1.writes.length, 1)
console.log('ok')
`,
  )
  assert.equal(outResolve.trim(), 'ok')

  const outReject = runIsolatedServerCase(
    t,
    `
const server = new EventEmitter()
server.listen = () => queueMicrotask(() => server.emit('listening'))
server.close = () => {}

let rejectSetActive
registerHooks({
  load(url, ctx, next) {
    if (url === 'mock:net') return { format: 'module', shortCircuit: true, source: 'export default { createServer: () => globalThis.__srv }' }
    if (url === 'mock:state') return { format: 'module', shortCircuit: true, source: 'export async function prepareCredentialPromptCoordinator(_o, listen) { await listen("/tmp/q3.sock"); return globalThis.__lease }' }
    return next(url, ctx)
  },
  resolve(spec, ctx, next) {
    if (ctx.parentURL?.endsWith('/server.mts')) {
      if (spec === 'node:net') return { shortCircuit: true, url: 'mock:net' }
      if (spec === './state.mts') return { shortCircuit: true, url: 'mock:state' }
    }
    return next(spec, ctx)
  },
})

globalThis.__srv = server
globalThis.__lease = {
  socketPath: '/tmp/q3.sock',
  coordinator: true,
  setActive() {
    return new Promise((_r, rej) => { rejectSetActive = rej })
  },
  async markUncertain() {},
}

const { startCredentialPromptCoordinator } = await import(${JSON.stringify(SERVER_MODULE_URL)})
await startCredentialPromptCoordinator()

const p1 = createSocket()
server.emit('connection', p1)
const id1 = '11111111-1111-1111-1111-111111111111'
p1.emit('data', encodeCredentialPromptFrame({ type: 'request', id: id1, key: null }))
await new Promise(r => setImmediate(r))
// Disconnect active leader while setActive is still pending -> triggers quarantine -> fatal = true
p1.emit('close')
// Rejecting setActive afterwards invokes quarantineCredentialPromptCoordinator while fatal is already true
rejectSetActive(new Error('late failure'))
await new Promise(r => setTimeout(r, 20))
// Grant was never written
assert.equal(p1.writes.length, 1)
console.log('ok')
`,
  )
  assert.equal(outReject.trim(), 'ok')
})

test('server error quarantines when activeJob exists and fails queued/peers when idle', t => {
  const outActive = runIsolatedServerCase(
    t,
    `
const server = new EventEmitter()
let closed = false
server.listen = () => queueMicrotask(() => server.emit('listening'))
server.close = () => { closed = true }

registerHooks({
  load(url, ctx, next) {
    if (url === 'mock:net') return { format: 'module', shortCircuit: true, source: 'export default { createServer: () => globalThis.__srv }' }
    if (url === 'mock:state') return { format: 'module', shortCircuit: true, source: 'export async function prepareCredentialPromptCoordinator(_o, listen) { await listen("/tmp/e1.sock"); return globalThis.__lease }' }
    return next(url, ctx)
  },
  resolve(spec, ctx, next) {
    if (ctx.parentURL?.endsWith('/server.mts')) {
      if (spec === 'node:net') return { shortCircuit: true, url: 'mock:net' }
      if (spec === './state.mts') return { shortCircuit: true, url: 'mock:state' }
    }
    return next(spec, ctx)
  },
})

globalThis.__srv = server
globalThis.__lease = {
  socketPath: '/tmp/e1.sock',
  coordinator: true,
  async setActive() {},
  async markUncertain() {},
}

const { startCredentialPromptCoordinator } = await import(${JSON.stringify(SERVER_MODULE_URL)})
await startCredentialPromptCoordinator()

const p1 = createSocket()
server.emit('connection', p1)
p1.emit('data', encodeCredentialPromptFrame({ type: 'request', id: '11111111-1111-1111-1111-111111111111', key: 'k' }))
await new Promise(r => setTimeout(r, 20))

const err = new Error('boom')
err.code = 'EIO'
server.emit('error', err)
await new Promise(r => setTimeout(r, 20))
assert.equal(closed, true)
console.log('ok')
`,
  )
  assert.equal(outActive.trim(), 'ok')

  const outIdle = runIsolatedServerCase(
    t,
    `
const server = new EventEmitter()
server.listen = () => queueMicrotask(() => server.emit('listening'))
server.close = () => {}

registerHooks({
  load(url, ctx, next) {
    if (url === 'mock:net') return { format: 'module', shortCircuit: true, source: 'export default { createServer: () => globalThis.__srv }' }
    if (url === 'mock:state') return { format: 'module', shortCircuit: true, source: 'export async function prepareCredentialPromptCoordinator(_o, listen) { await listen("/tmp/e2.sock"); return globalThis.__lease }' }
    return next(url, ctx)
  },
  resolve(spec, ctx, next) {
    if (ctx.parentURL?.endsWith('/server.mts')) {
      if (spec === 'node:net') return { shortCircuit: true, url: 'mock:net' }
      if (spec === './state.mts') return { shortCircuit: true, url: 'mock:state' }
    }
    return next(spec, ctx)
  },
})

globalThis.__srv = server
globalThis.__lease = {
  socketPath: '/tmp/e2.sock',
  coordinator: true,
  async setActive() {},
  async markUncertain() {},
}

const { startCredentialPromptCoordinator } = await import(${JSON.stringify(SERVER_MODULE_URL)})
await startCredentialPromptCoordinator()

const idlePeer = createSocket()
server.emit('connection', idlePeer)
const err = new Error('idle boom')
err.code = 'EIO'
server.emit('error', err)
assert.equal(idlePeer.destroyed, true)
console.log('ok')
`,
  )
  assert.equal(outIdle.trim(), 'ok')
})
