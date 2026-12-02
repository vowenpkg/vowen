import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { PassThrough } from 'node:stream'
import test from 'node:test'

interface ReadSecretCall {
  account: string
  service: string
}

interface HostMockState {
  env: Record<string, string | undefined>
  exitCalls: Array<number | undefined>
  exitHandler: (code?: number) => void
  readSecretCalls: ReadSecretCall[]
  readSecretHandler: (address: ReadSecretCall) => Promise<string | undefined>
  stdin: PassThrough
  stdout: PassThrough
}

const MOCK_KEY = Symbol.for('vowen.test.nativeMessagingHostMocks')

const mockState: HostMockState = {
  env: {},
  exitCalls: [],
  exitHandler: () => {},
  readSecretCalls: [],
  readSecretHandler: async () => undefined,
  stdin: new PassThrough(),
  stdout: new PassThrough(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:host-keychain-store') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeMessagingHostMocks')]
          export function readSecret(address) {
            state.readSecretCalls.push(address)
            return state.readSecretHandler(address)
          }
        `,
      }
    }
    if (url === 'mock:host-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nativeMessagingHostMocks')]
          export default {
            get env() {
              return state.env
            },
            get stdin() {
              return state.stdin
            },
            get stdout() {
              return state.stdout
            },
            exit(code) {
              state.exitCalls.push(code)
              return state.exitHandler(code)
            },
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/native-messaging/host.mts')
    ) {
      if (specifier === '../auth/keychain/store.mts') {
        return { shortCircuit: true, url: 'mock:host-keychain-store' }
      }
      if (specifier === 'node:process') {
        return { shortCircuit: true, url: 'mock:host-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { handleOne, runHost } =
  await import('../../../../.vowen/scripts/native-messaging/host.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.env = {}
  mockState.exitCalls.length = 0
  mockState.exitHandler = () => {
    mockState.stdin.destroy()
  }
  mockState.readSecretCalls.length = 0
  mockState.readSecretHandler = async () => undefined
  mockState.stdin = new PassThrough()
  mockState.stdout = new PassThrough()
}

function encodeFrame(payload: Buffer | string): Buffer {
  const body =
    typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload
  const header = Buffer.allocUnsafe(4)
  header.writeUInt32LE(body.length, 0)
  return Buffer.concat([header, body])
}

function encodeHeaderOnly(length: number): Buffer {
  const header = Buffer.allocUnsafe(4)
  header.writeUInt32LE(length, 0)
  return header
}

function readSingleResponse(stdout: PassThrough): unknown {
  const chunk = stdout.read() as Buffer | null
  assert.ok(chunk && chunk.length >= 4, 'expected framed response on stdout')
  const length = chunk.readUInt32LE(0)
  assert.equal(chunk.length, 4 + length)
  return JSON.parse(chunk.subarray(4).toString('utf8'))
}

async function sendFrameAndHandle(frame: Buffer): Promise<void> {
  const pending = handleOne()
  mockState.stdin.write(frame)
  await pending
}

test('handleOne rejects zero-length message', async () => {
  resetMocks()
  await sendFrameAndHandle(encodeHeaderOnly(0))
  assert.deepEqual(readSingleResponse(mockState.stdout), {
    error: 'invalid message length: 0',
  })
})

test('handleOne rejects oversized message length', async () => {
  resetMocks()
  await sendFrameAndHandle(encodeHeaderOnly(1_048_577))
  assert.deepEqual(readSingleResponse(mockState.stdout), {
    error: 'invalid message length: 1048577',
  })
})

test('handleOne rejects invalid JSON body', async () => {
  resetMocks()
  await sendFrameAndHandle(encodeFrame('{not-json'))
  assert.deepEqual(readSingleResponse(mockState.stdout), {
    error: 'message is not valid JSON',
  })
})

test('handleOne rejects unknown message type', async () => {
  resetMocks()
  await sendFrameAndHandle(encodeFrame(JSON.stringify({ type: 'ping' })))
  assert.deepEqual(readSingleResponse(mockState.stdout), {
    error: 'unknown message type: ping',
  })
})

test('handleOne returns SOCKET_API_TOKEN from environment', async () => {
  resetMocks()
  mockState.env = {
    SOCKET_API_KEY: 'key-fallback',
    SOCKET_API_TOKEN: 'env-token',
  }
  await sendFrameAndHandle(
    encodeFrame(JSON.stringify({ type: 'get-api-token' })),
  )
  assert.deepEqual(readSingleResponse(mockState.stdout), {
    token: 'env-token',
  })
  assert.equal(mockState.readSecretCalls.length, 0)
})

test('handleOne falls back to SOCKET_API_KEY from environment', async () => {
  resetMocks()
  mockState.env = { SOCKET_API_KEY: 'env-key' }
  await sendFrameAndHandle(
    encodeFrame(JSON.stringify({ type: 'get-api-token' })),
  )
  assert.deepEqual(readSingleResponse(mockState.stdout), {
    token: 'env-key',
  })
  assert.equal(mockState.readSecretCalls.length, 0)
})

test('handleOne falls back to keychain readSecret and tolerates rejections', async () => {
  resetMocks()
  mockState.readSecretHandler = async address => {
    if (
      address.service === 'socketsecurity' &&
      address.account === 'SOCKET_API_TOKEN'
    ) {
      throw new Error('keychain locked')
    }
    if (
      address.service === 'socket-cli' &&
      address.account === 'SOCKET_API_KEY'
    ) {
      return 'keychain-token'
    }
    return undefined
  }
  await sendFrameAndHandle(
    encodeFrame(JSON.stringify({ type: 'get-api-token' })),
  )
  assert.deepEqual(readSingleResponse(mockState.stdout), {
    token: 'keychain-token',
  })
  assert.deepEqual(mockState.readSecretCalls, [
    { account: 'SOCKET_API_TOKEN', service: 'socketsecurity' },
    { account: 'SOCKET_API_KEY', service: 'socketsecurity' },
    { account: 'SOCKET_API_TOKEN', service: 'socket-cli' },
    { account: 'SOCKET_API_KEY', service: 'socket-cli' },
  ])
})

test('handleOne returns error when no token exists in env or keychain', async () => {
  resetMocks()
  await sendFrameAndHandle(
    encodeFrame(JSON.stringify({ type: 'get-api-token' })),
  )
  assert.deepEqual(readSingleResponse(mockState.stdout), {
    error:
      'Socket API token not found. Set SOCKET_API_TOKEN in your environment.',
  })
  assert.equal(mockState.readSecretCalls.length, 4)
})

test('handleOne reassembles split chunks and unshifts excess bytes for next read', async () => {
  resetMocks()
  mockState.env = { SOCKET_API_TOKEN: 'chunked-token' }
  const frame = encodeFrame(JSON.stringify({ type: 'get-api-token' }))

  const pending = handleOne()
  mockState.stdin.write(frame.subarray(0, 2))
  mockState.stdin.write(frame.subarray(2, 6))
  setImmediate(() => {
    mockState.stdin.write(frame.subarray(6))
  })
  await pending

  assert.deepEqual(readSingleResponse(mockState.stdout), {
    token: 'chunked-token',
  })
})

test('handleOne rejects when stdin closes before message completes', async () => {
  resetMocks()
  const promise = handleOne()
  mockState.stdin.write(Buffer.from([1, 0]))
  mockState.stdin.end()
  await assert.rejects(promise, {
    message: 'stdin closed before message was complete',
  })
})

test('handleOne rejects when stdin emits an error', async () => {
  resetMocks()
  const promise = handleOne()
  mockState.stdin.emit('error', new Error('read failure'))
  await assert.rejects(promise, {
    message: 'read failure',
  })
})

test('runHost processes incoming message and exits cleanly when handleOne throws', async () => {
  resetMocks()
  mockState.env = { SOCKET_API_TOKEN: 'loop-token' }
  const outChunks: Buffer[] = []
  let ranCount = 0
  mockState.stdout.on('data', (chunk: Buffer) => {
    outChunks.push(chunk)
    ranCount += 1
    // Trigger EOF on next read so runHost enters catch -> process.exit(0).
    mockState.stdin.end()
  })

  const loopPromise = runHost()
  mockState.stdin.write(encodeFrame(JSON.stringify({ type: 'get-api-token' })))
  await loopPromise

  assert.equal(ranCount, 1)
  assert.deepEqual(mockState.exitCalls, [0])
  const output = Buffer.concat(outChunks)
  const length = output.readUInt32LE(0)
  assert.deepEqual(
    JSON.parse(output.subarray(4, 4 + length).toString('utf8')),
    {
      token: 'loop-token',
    },
  )
})
