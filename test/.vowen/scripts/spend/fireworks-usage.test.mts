import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'
import { pathToFileURL } from 'node:url'

interface CredentialsMockState {
  readCredential?:
    | ((
        name: 'fireworksApiKey' | 'fireworksAccountId',
      ) => Promise<string | undefined>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.spend.fireworks-usage.test.mocks')
const mockState: CredentialsMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'spend/fireworks-usage.mts'),
).href
const CREDENTIALS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/provider-credentials.mts'),
).href
const MOCK_QUERY = '?fireworks-usage-mock=1'

const WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.spend.fireworks-usage.test.mocks')]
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
  USAGE_TIMEOUT_MS,
  billingSummaryUrl,
  readFireworksSpend,
  sumBillingSummary,
} = await import('../../../../.vowen/scripts/spend/fireworks-usage.mts')

test('billingSummaryUrl encodes accountId and exports USAGE_TIMEOUT_MS', () => {
  assert.equal(USAGE_TIMEOUT_MS, 2000)
  assert.equal(
    billingSummaryUrl('acct-123'),
    'https://api.fireworks.ai/v1/accounts/acct-123/billing/summary',
  )
  assert.equal(
    billingSummaryUrl('acct/with space'),
    'https://api.fireworks.ai/v1/accounts/acct%2Fwith%20space/billing/summary',
  )
})

test('sumBillingSummary handles valid, empty, and malformed payloads', () => {
  assert.equal(sumBillingSummary(null), undefined)
  assert.equal(sumBillingSummary(undefined), undefined)
  assert.equal(sumBillingSummary('bad'), undefined)
  assert.equal(sumBillingSummary({}), undefined)
  assert.equal(sumBillingSummary({ lineItems: 'bad' }), undefined)
  assert.equal(sumBillingSummary({ lineItems: [] }), 0)

  assert.equal(
    sumBillingSummary({
      lineItems: [
        null,
        'skip',
        { totalCost: 'not-a-number' },
        { totalCost: Number.NaN },
        { totalCost: Number.POSITIVE_INFINITY },
      ],
    }),
    undefined,
  )

  assert.equal(
    sumBillingSummary({
      lineItems: [
        null,
        { totalCost: 12.25 },
        { totalCost: '7.5' },
        { totalCost: 'bad' },
      ],
    }),
    19.75,
  )
})

test('readFireworksSpend returns undefined when credentials are missing', async () => {
  let fetched = false
  const fetchImpl: typeof fetch = async () => {
    fetched = true
    return new Response('{}', { status: 200 })
  }

  assert.equal(
    await readFireworksSpend(0, 1000, {
      fetchImpl,
      read: async name => (name === 'fireworksApiKey' ? 'fw-key' : undefined),
    }),
    undefined,
  )
  assert.equal(
    await readFireworksSpend(0, 1000, {
      fetchImpl,
      read: async name =>
        name === 'fireworksAccountId' ? 'acct-1' : undefined,
    }),
    undefined,
  )
  assert.equal(fetched, false)
})

test('readFireworksSpend queries billing summary and handles HTTP/network errors', async t => {
  const fromMs = Date.UTC(2026, 0, 1, 0, 0, 0)
  const toMs = Date.UTC(2026, 0, 15, 0, 0, 0)
  const read = async (
    name: 'fireworksApiKey' | 'fireworksAccountId',
  ): Promise<string | undefined> =>
    name === 'fireworksApiKey' ? 'secret-key' : 'acct-42'

  let seenUrl: string | undefined
  let seenInit: RequestInit | undefined
  const total = await readFireworksSpend(fromMs, toMs, {
    read,
    fetchImpl: async (input, init) => {
      seenUrl = String(input)
      seenInit = init
      return new Response(
        JSON.stringify({
          lineItems: [{ totalCost: '3.50' }, { totalCost: 1.5 }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    },
  })

  assert.equal(total, 5)
  assert.ok(seenUrl)
  const parsedUrl = new URL(seenUrl)
  assert.equal(
    `${parsedUrl.origin}${parsedUrl.pathname}`,
    'https://api.fireworks.ai/v1/accounts/acct-42/billing/summary',
  )
  assert.equal(
    parsedUrl.searchParams.get('startTime'),
    '2026-01-01T00:00:00.000Z',
  )
  assert.equal(
    parsedUrl.searchParams.get('endTime'),
    '2026-01-15T00:00:00.000Z',
  )
  assert.deepEqual(seenInit?.headers, { authorization: 'Bearer secret-key' })
  assert.ok(seenInit?.signal instanceof AbortSignal)

  // Non-OK HTTP status returns undefined.
  assert.equal(
    await readFireworksSpend(fromMs, toMs, {
      read,
      fetchImpl: async () => new Response('unauthorized', { status: 401 }),
    }),
    undefined,
  )

  // Rejected fetch returns undefined.
  assert.equal(
    await readFireworksSpend(fromMs, toMs, {
      read,
      fetchImpl: async () => {
        throw new Error('offline')
      },
    }),
    undefined,
  )

  // Invalid JSON body returns undefined via catch.
  assert.equal(
    await readFireworksSpend(fromMs, toMs, {
      read,
      fetchImpl: async () => new Response('not-json', { status: 200 }),
    }),
    undefined,
  )

  // Default options path uses global fetch and mocked readCredential safely.
  t.after(() => {
    mockState.readCredential = undefined
  })
  mockState.readCredential = read
  mock.method(globalThis, 'fetch', async () => {
    return new Response(JSON.stringify({ lineItems: [{ totalCost: 2.25 }] }), {
      status: 200,
    })
  })
  assert.equal(await readFireworksSpend(fromMs, toMs), 2.25)
})
