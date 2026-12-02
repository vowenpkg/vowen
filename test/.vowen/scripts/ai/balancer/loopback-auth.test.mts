import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface LoopbackAuthMockState {
  clearCacheCalls: number
  readSecret?: (address: {
    account: string
    service: string
  }) => Promise<string | undefined>
  writeSecret?: (entry: {
    account: string
    service: string
    value: string
  }) => Promise<void>
}

const MOCK_KEY = Symbol.for('vowen.loopback-auth.test.mocks')
const mockState: LoopbackAuthMockState = { clearCacheCalls: 0 }
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/balancer/loopback-auth.mts'),
).href
const KEYCHAIN_STORE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'auth/keychain/store.mts'),
).href
const MOCK_URL = 'vowen-mock://loopback-auth/keychain-store.mts'

const WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.loopback-auth.test.mocks')]
export function clearCache() {
  state.clearCacheCalls += 1
}
export async function readSecret(address) {
  return state.readSecret ? state.readSecret(address) : undefined
}
export async function writeSecret(entry) {
  if (state.writeSecret) {
    return state.writeSecret(entry)
  }
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === KEYCHAIN_STORE_URL) {
        return { ...resolved, shortCircuit: true, url: MOCK_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  installTypeSafeLoopbackCapability,
  isTypeSafeLoopbackCapability,
  readTypeSafeLoopbackCapability,
  TYPESAFE_LOOPBACK_CAPABILITY_ACCOUNT,
  TYPESAFE_LOOPBACK_CAPABILITY_BYTES,
  TYPESAFE_LOOPBACK_CAPABILITY_SERVICE,
} = await import('../../../../../.vowen/scripts/ai/balancer/loopback-auth.mts')

describe('loopback-auth', () => {
  const validCapability = 'a'.repeat(TYPESAFE_LOOPBACK_CAPABILITY_BYTES * 2)

  beforeEach(() => {
    mockState.clearCacheCalls = 0
    mockState.readSecret = undefined
    mockState.writeSecret = undefined
  })

  it('validates 64-character lowercase hex capability tokens', () => {
    assert.equal(isTypeSafeLoopbackCapability(undefined), false)
    assert.equal(isTypeSafeLoopbackCapability('short'), false)
    assert.equal(
      isTypeSafeLoopbackCapability(
        'A'.repeat(TYPESAFE_LOOPBACK_CAPABILITY_BYTES * 2),
      ),
      false,
    )
    assert.equal(isTypeSafeLoopbackCapability(`${'0'.repeat(63)}g`), false)
    assert.equal(isTypeSafeLoopbackCapability(validCapability), true)
    assert.equal(
      isTypeSafeLoopbackCapability('0123456789abcdef'.repeat(4)),
      true,
    )
  })

  it('reads capability from injected reader and filters invalid values', async () => {
    const seenAddresses: Array<{ account: string; service: string }> = []
    const valid = await readTypeSafeLoopbackCapability({
      read: async address => {
        seenAddresses.push(address)
        return validCapability
      },
    })
    assert.equal(valid, validCapability)
    assert.deepEqual(seenAddresses, [
      {
        account: TYPESAFE_LOOPBACK_CAPABILITY_ACCOUNT,
        service: TYPESAFE_LOOPBACK_CAPABILITY_SERVICE,
      },
    ])

    const invalid = await readTypeSafeLoopbackCapability({
      read: async () => 'not-valid-hex',
    })
    assert.equal(invalid, undefined)
  })

  it('reads capability using default keychain store when no reader is passed', async () => {
    mockState.readSecret = async () => 'f'.repeat(64)
    assert.equal(await readTypeSafeLoopbackCapability(), 'f'.repeat(64))

    mockState.readSecret = async () => undefined
    assert.equal(await readTypeSafeLoopbackCapability(), undefined)
  })

  it('skips installation when a valid capability already exists', async () => {
    let randomCalled = false
    let writeCalled = false
    await installTypeSafeLoopbackCapability({
      random: size => {
        randomCalled = true
        return Buffer.alloc(size, 1)
      },
      read: async () => validCapability,
      write: async () => {
        writeCalled = true
      },
    })
    assert.equal(randomCalled, false)
    assert.equal(writeCalled, false)
    assert.equal(mockState.clearCacheCalls, 0)
  })

  it('installs a new capability and clears cache when missing or invalid', async () => {
    const written: Array<{ account: string; service: string; value: string }> =
      []
    await installTypeSafeLoopbackCapability({
      random: size => Buffer.alloc(size, 0xab),
      read: async () => 'invalid',
      write: async entry => {
        written.push(entry)
      },
    })
    assert.deepEqual(written, [
      {
        account: TYPESAFE_LOOPBACK_CAPABILITY_ACCOUNT,
        service: TYPESAFE_LOOPBACK_CAPABILITY_SERVICE,
        value: 'ab'.repeat(TYPESAFE_LOOPBACK_CAPABILITY_BYTES),
      },
    ])
    assert.equal(mockState.clearCacheCalls, 1)
  })

  it('installs capability using default random, read, and write dependencies', async () => {
    const written: Array<{ account: string; service: string; value: string }> =
      []
    mockState.readSecret = async () => undefined
    mockState.writeSecret = async entry => {
      written.push(entry)
    }

    await installTypeSafeLoopbackCapability()

    assert.equal(written.length, 1)
    assert.equal(written[0]?.account, TYPESAFE_LOOPBACK_CAPABILITY_ACCOUNT)
    assert.equal(written[0]?.service, TYPESAFE_LOOPBACK_CAPABILITY_SERVICE)
    assert.equal(isTypeSafeLoopbackCapability(written[0]?.value), true)
    assert.equal(mockState.clearCacheCalls, 1)
  })
})
