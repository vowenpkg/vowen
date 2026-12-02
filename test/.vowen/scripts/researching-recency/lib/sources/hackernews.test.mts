import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { errorMessage } from '../../../../../../.vowen/scripts/researching-recency/lib/sources/http.mts'
import type { FetchContext } from '../../../../../../.vowen/scripts/researching-recency/lib/types.mts'

const HACKERNEWS_URL = new URL(
  '../../../../../../.vowen/scripts/researching-recency/lib/sources/hackernews.mts',
  import.meta.url,
).href

interface MockState {
  calls: Array<{ options: unknown; url: string }>
  errorMessage: typeof errorMessage
  httpJsonImpl: (url: string, options?: unknown) => Promise<unknown>
}

const MOCK_KEY = Symbol.for('vowen.test.researchingRecency.hackernewsMockState')
const mockState: MockState = {
  calls: [],
  errorMessage,
  httpJsonImpl: async () => ({ hits: [] }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:hackernews-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.researchingRecency.hackernewsMockState')]
          export const errorMessage = state.errorMessage
          export async function httpJson(url, options) {
            state.calls.push({ url, options })
            return await state.httpJsonImpl(url, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === HACKERNEWS_URL && specifier === './http.mts') {
      return { shortCircuit: true, url: 'mock:hackernews-http' }
    }
    return nextResolve(specifier, context)
  },
})

const { buildSearchUrl, hackernewsAdapter, toSourceItem } =
  await import('../../../../../../.vowen/scripts/researching-recency/lib/sources/hackernews.mts')

test.after(() => {
  hooks.deregister()
})

function resetMock(
  impl: MockState['httpJsonImpl'] = async () => ({ hits: [] }),
): void {
  mockState.calls.length = 0
  mockState.httpJsonImpl = impl
}

const CONTEXT: FetchContext = {
  days: 10,
  now: Date.parse('2026-06-15T12:00:00.000Z'),
  perStream: 15,
}

test('buildSearchUrl formats Algolia HN search URL and numeric filters', () => {
  const url = new URL(buildSearchUrl('typescript compiler', CONTEXT))
  assert.equal(
    url.origin + url.pathname,
    'https://hn.algolia.com/api/v1/search',
  )
  assert.equal(url.searchParams.get('query'), 'typescript compiler')
  assert.equal(url.searchParams.get('tags'), 'story')
  const expectedTs = Math.floor((CONTEXT.now - 10 * 86_400_000) / 1000)
  assert.equal(
    url.searchParams.get('numericFilters'),
    `created_at_i>${expectedTs},points>2`,
  )
  assert.equal(url.searchParams.get('hitsPerPage'), '15')
})

test('toSourceItem maps full hit and falls back on missing fields', () => {
  const full = toSourceItem({
    author: 'pg',
    created_at_i: 1_700_000_000,
    num_comments: 33,
    objectID: '12345',
    points: 100,
    title: 'Show HN: Vowen',
    url: 'https://example.test/post',
  })
  assert.deepEqual(full, {
    author: 'pg',
    body: '',
    container: 'Hacker News',
    engagement: { comments: 33, points: 100 },
    itemId: '12345',
    metadata: { hnUrl: 'https://news.ycombinator.com/item?id=12345' },
    publishedAt: new Date(1_700_000_000 * 1000).toISOString(),
    snippet: 'Show HN: Vowen',
    source: 'hackernews',
    title: 'Show HN: Vowen',
    url: 'https://example.test/post',
  })

  const minimal = toSourceItem({
    author: '',
    objectID: '999',
    url: '',
  })
  assert.deepEqual(minimal, {
    author: undefined,
    body: '',
    container: 'Hacker News',
    engagement: { comments: 0, points: 0 },
    itemId: '999',
    metadata: { hnUrl: 'https://news.ycombinator.com/item?id=999' },
    publishedAt: undefined,
    snippet: '',
    source: 'hackernews',
    title: '',
    url: 'https://news.ycombinator.com/item?id=999',
  })

  const emptyId = toSourceItem({})
  assert.equal(emptyId.itemId, '')
  assert.equal(emptyId.url, 'https://news.ycombinator.com/item?id=')
})

test('hackernewsAdapter metadata and fetch success, malformed, and error paths', async () => {
  assert.equal(hackernewsAdapter.source, 'hackernews')
  assert.equal(hackernewsAdapter.isAvailable(), true)

  resetMock(async () => ({
    hits: [{ objectID: '1', points: 10, title: 'Hit 1' }],
  }))
  const ok = await hackernewsAdapter.fetch('vowen', CONTEXT)
  assert.equal(ok.source, 'hackernews')
  assert.equal(ok.status, 'ok')
  assert.equal(ok.items.length, 1)
  assert.equal(ok.items[0]!.itemId, '1')
  assert.deepEqual(mockState.calls[0]!.options, { timeout: 30_000 })

  resetMock(async () => ({}))
  const missingHits = await hackernewsAdapter.fetch('vowen', CONTEXT)
  assert.deepEqual(missingHits, {
    items: [],
    source: 'hackernews',
    status: 'ok',
  })

  resetMock(async () => 'unexpected-string')
  const nonObj = await hackernewsAdapter.fetch('vowen', CONTEXT)
  assert.deepEqual(nonObj, { items: [], source: 'hackernews', status: 'ok' })

  resetMock(async () => {
    throw new Error('algolia down')
  })
  const errResult = await hackernewsAdapter.fetch('vowen', CONTEXT)
  assert.deepEqual(errResult, {
    items: [],
    note: 'algolia down',
    source: 'hackernews',
    status: 'error',
  })
})
