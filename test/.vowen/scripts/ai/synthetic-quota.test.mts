import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

interface QuotaMockState {
  readCredential?: ((name: string) => Promise<string | undefined>) | undefined
}

const MOCK_KEY = Symbol.for('vowen.ai.synthetic-quota.test.mocks')
const mockState: QuotaMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/synthetic-quota.mts'),
).href
const CREDENTIALS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/provider/credentials.mts'),
).href
const MOCK_QUERY = '?synthetic-quota-mock=1'

const WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.ai.synthetic-quota.test.mocks')]
export async function readCredential(name) {
  if (!state.readCredential) {
    return undefined
  }
  return await state.readCredential(name)
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === CREDENTIALS_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${CREDENTIALS_URL}${MOCK_QUERY}`) {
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
  QUOTA_TIMEOUT_MS,
  SYNTHETIC_QUOTA_URL,
  parseSyntheticQuota,
  readSyntheticQuota,
  remainingFromQuota,
} = await import('../../../../.vowen/scripts/ai/synthetic-quota.mts')

describe('synthetic-quota', () => {
  beforeEach(() => {
    mockState.readCredential = undefined
  })

  it('exports expected endpoint and timeout constants', () => {
    assert.equal(SYNTHETIC_QUOTA_URL, 'https://api.synthetic.new/v2/quotas')
    assert.equal(QUOTA_TIMEOUT_MS, 2000)
  })

  it('parses valid quota payloads and rejects malformed shapes', () => {
    assert.equal(parseSyntheticQuota(null), undefined)
    assert.equal(parseSyntheticQuota(undefined), undefined)
    assert.equal(parseSyntheticQuota('invalid'), undefined)
    assert.equal(parseSyntheticQuota({}), undefined)
    assert.equal(parseSyntheticQuota({ subscription: null }), undefined)
    assert.equal(parseSyntheticQuota({ subscription: 'nope' }), undefined)
    assert.equal(
      parseSyntheticQuota({ subscription: { limit: 0, requests: 0 } }),
      undefined,
    )
    assert.equal(
      parseSyntheticQuota({ subscription: { limit: -5, requests: 0 } }),
      undefined,
    )
    assert.equal(
      parseSyntheticQuota({
        subscription: { limit: Number.POSITIVE_INFINITY, requests: 0 },
      }),
      undefined,
    )
    assert.equal(
      parseSyntheticQuota({ subscription: { limit: '100', requests: 0 } }),
      undefined,
    )
    assert.equal(
      parseSyntheticQuota({ subscription: { limit: 100, requests: -1 } }),
      undefined,
    )
    assert.equal(
      parseSyntheticQuota({
        subscription: { limit: 100, requests: Number.NaN },
      }),
      undefined,
    )
    assert.equal(
      parseSyntheticQuota({ subscription: { limit: 100, requests: '5' } }),
      undefined,
    )

    assert.deepEqual(
      parseSyntheticQuota({
        subscription: {
          limit: 100,
          renewsAt: '2026-12-01T00:00:00Z',
          requests: 25,
        },
      }),
      {
        limit: 100,
        renewsAt: '2026-12-01T00:00:00Z',
        requests: 25,
      },
    )

    assert.deepEqual(
      parseSyntheticQuota({
        subscription: {
          limit: 100,
          renewsAt: 12_345,
          requests: 0,
        },
      }),
      {
        limit: 100,
        renewsAt: '',
        requests: 0,
      },
    )
  })

  it('returns undefined when no syntheticApiKey credential is available', async () => {
    let called = false
    mockState.readCredential = async name => {
      assert.equal(name, 'syntheticApiKey')
      return undefined
    }
    const result = await readSyntheticQuota(async () => {
      called = true
      return new Response('{}', { status: 200 })
    })
    assert.equal(result, undefined)
    assert.equal(called, false)
  })

  it('reads quota with bearer authorization and handles non-ok, invalid, or thrown responses', async t => {
    mockState.readCredential = async () => 'syn-secret-token'

    let capturedUrl: string | URL | Request | undefined
    let capturedInit: RequestInit | undefined
    const okQuota = await readSyntheticQuota(async (url, init) => {
      capturedUrl = url
      capturedInit = init
      return new Response(
        JSON.stringify({
          subscription: {
            limit: 500,
            renewsAt: '2026-12-02T00:00:00Z',
            requests: 120,
          },
        }),
        { status: 200 },
      )
    })
    assert.equal(capturedUrl, SYNTHETIC_QUOTA_URL)
    assert.deepEqual(capturedInit?.headers, {
      authorization: 'Bearer syn-secret-token',
    })
    assert.ok(capturedInit?.signal instanceof AbortSignal)
    assert.deepEqual(okQuota, {
      limit: 500,
      renewsAt: '2026-12-02T00:00:00Z',
      requests: 120,
    })

    const notOk = await readSyntheticQuota(
      async () => new Response('rate limited', { status: 429 }),
    )
    assert.equal(notOk, undefined)

    const badJson = await readSyntheticQuota(
      async () => new Response('not-json', { status: 200 }),
    )
    assert.equal(badJson, undefined)

    const badShape = await readSyntheticQuota(
      async () => new Response('{"ok":true}', { status: 200 }),
    )
    assert.equal(badShape, undefined)

    const networkFailure = await readSyntheticQuota(async () => {
      throw new Error('offline')
    })
    assert.equal(networkFailure, undefined)

    // Also verify default global fetch parameter path using a safe mock.
    const fetchMock = mock.method(
      globalThis,
      'fetch',
      async () =>
        new Response(
          JSON.stringify({
            subscription: { limit: 10, requests: 3 },
          }),
          { status: 200 },
        ),
    )
    t.after(() => fetchMock.mock.restore())
    const fromDefaultFetch = await readSyntheticQuota()
    assert.deepEqual(fromDefaultFetch, {
      limit: 10,
      renewsAt: '',
      requests: 3,
    })
  })

  it('clamps remaining fraction between 0 and 1', () => {
    assert.equal(
      remainingFromQuota({ limit: 100, renewsAt: '', requests: 0 }),
      1,
    )
    assert.equal(
      remainingFromQuota({ limit: 100, renewsAt: '', requests: 25 }),
      0.75,
    )
    assert.equal(
      remainingFromQuota({ limit: 100, renewsAt: '', requests: 100 }),
      0,
    )
    assert.equal(
      remainingFromQuota({ limit: 100, renewsAt: '', requests: 150 }),
      0,
    )
    assert.equal(
      remainingFromQuota({ limit: 100, renewsAt: '', requests: -10 }),
      1,
    )
  })
})
