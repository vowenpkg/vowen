import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { errorMessage } from '../../../../../../.vowen/scripts/researching-recency/lib/sources/http.mts'
import type { FetchContext } from '../../../../../../.vowen/scripts/researching-recency/lib/types.mts'

const LOBSTERS_URL = new URL(
  '../../../../../../.vowen/scripts/researching-recency/lib/sources/lobsters.mts',
  import.meta.url,
).href

interface MockState {
  calls: Array<{ options: unknown; url: string }>
  errorMessage: typeof errorMessage
  httpJsonImpl: (url: string, options?: unknown) => Promise<unknown>
}

const MOCK_KEY = Symbol.for('vowen.test.researchingRecency.lobstersMockState')
const mockState: MockState = {
  calls: [],
  errorMessage,
  httpJsonImpl: async () => [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:lobsters-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.researchingRecency.lobstersMockState')]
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
    if (context.parentURL === LOBSTERS_URL && specifier === './http.mts') {
      return { shortCircuit: true, url: 'mock:lobsters-http' }
    }
    return nextResolve(specifier, context)
  },
})

const { feedUrl, lobstersAdapter, tagsForQuery, toSourceItem } =
  await import('../../../../../../.vowen/scripts/researching-recency/lib/sources/lobsters.mts')

test.after(() => {
  hooks.deregister()
})

function resetMock(impl: MockState['httpJsonImpl'] = async () => []): void {
  mockState.calls.length = 0
  mockState.httpJsonImpl = impl
}

const CONTEXT: FetchContext = {
  days: 7,
  now: Date.parse('2026-06-15T12:00:00.000Z'),
  perStream: 3,
}

test('tagsForQuery matches known tags and falls back to programming', () => {
  assert.deepEqual(tagsForQuery('Rust async & Python!'), ['python', 'rust'])
  assert.deepEqual(tagsForQuery('zig embedded'), ['programming'])
  assert.deepEqual(tagsForQuery('...'), ['programming'])
})

test('feedUrl encodes tag into Lobsters tag feed URL', () => {
  assert.equal(feedUrl('rust'), 'https://lobste.rs/t/rust.json')
  assert.equal(feedUrl('c++'), 'https://lobste.rs/t/c%2B%2B.json')
})

test('toSourceItem maps full story and defaults missing fields', () => {
  const full = toSourceItem({
    comment_count: 12,
    comments_url: 'https://lobste.rs/s/abc123/story',
    created_at: '2026-06-14T10:00:00Z',
    description_plain: 'Detailed summary',
    score: 25,
    short_id: 'abc123',
    submitter_user: 'alice',
    tags: ['rust', 'performance'],
    title: 'Fast Rust',
    url: 'https://example.test/fast-rust',
  })
  assert.deepEqual(full, {
    author: 'alice',
    body: 'Detailed summary',
    container: 'Lobsters',
    engagement: { comments: 12, score: 25 },
    itemId: 'abc123',
    metadata: {
      commentsUrl: 'https://lobste.rs/s/abc123/story',
      tags: ['rust', 'performance'],
    },
    publishedAt: '2026-06-14T10:00:00Z',
    snippet: 'Fast Rust',
    source: 'lobsters',
    title: 'Fast Rust',
    url: 'https://example.test/fast-rust',
  })

  const withFallbackUrl = toSourceItem({
    comments_url: 'https://lobste.rs/s/xyz/discuss',
    short_id: 'xyz',
    submitter_user: '',
    url: '',
  })
  assert.equal(withFallbackUrl.url, 'https://lobste.rs/s/xyz/discuss')
  assert.equal(withFallbackUrl.author, undefined)

  const minimal = toSourceItem({})
  assert.deepEqual(minimal, {
    author: undefined,
    body: '',
    container: 'Lobsters',
    engagement: { comments: 0, score: 0 },
    itemId: '',
    metadata: { commentsUrl: undefined, tags: [] },
    publishedAt: undefined,
    snippet: '',
    source: 'lobsters',
    title: '',
    url: '',
  })
})

test('lobstersAdapter metadata and fetch filtering, dedup, slicing, non-array, and error paths', async () => {
  assert.equal(lobstersAdapter.source, 'lobsters')
  assert.equal(lobstersAdapter.isAvailable(), true)

  resetMock(async url => {
    if (url.endsWith('/go.json')) {
      return [
        // Inside window
        {
          created_at: '2026-06-14T00:00:00Z',
          short_id: 's1',
          title: 'Recent Go',
        },
        // Outside window (> 7 days before 2026-06-15)
        {
          created_at: '2026-05-01T00:00:00Z',
          short_id: 'old',
          title: 'Old Go',
        },
        // Missing created_at -> included
        {
          short_id: 'no-date',
          title: 'Undated',
        },
      ]
    }
    return [
      // Duplicate of s1 across tags -> deduplicated
      {
        created_at: '2026-06-14T00:00:00Z',
        short_id: 's1',
        title: 'Dup',
      },
      // Invalid created_at -> included
      {
        created_at: 'not-a-date',
        short_id: 'bad-date',
        title: 'Bad Date',
      },
      // Missing short_id -> uses '' and is sliced off by perStream=3
      {
        created_at: '2026-06-15T00:00:00Z',
        title: 'Extra',
      },
    ]
  })

  const ok = await lobstersAdapter.fetch('go rust', CONTEXT)
  assert.equal(ok.source, 'lobsters')
  assert.equal(ok.status, 'ok')
  assert.deepEqual(
    ok.items.map(item => item.itemId),
    ['s1', 'no-date', 'bad-date'],
  )
  assert.deepEqual(
    mockState.calls.map(c => c.url),
    ['https://lobste.rs/t/go.json', 'https://lobste.rs/t/rust.json'],
  )
  assert.deepEqual(mockState.calls[0]!.options, { timeout: 30_000 })

  // Non-array response and undefined short_id on kept item.
  resetMock(async () => ({ unexpected: true }))
  const nonArray = await lobstersAdapter.fetch('zig', CONTEXT)
  assert.deepEqual(nonArray, { items: [], source: 'lobsters', status: 'ok' })

  resetMock(async () => [{ title: 'No ID' }])
  const noId = await lobstersAdapter.fetch('zig', CONTEXT)
  assert.equal(noId.items.length, 1)
  assert.equal(noId.items[0]!.itemId, '')

  // Error path.
  resetMock(async () => {
    throw new Error('lobsters timeout')
  })
  const errResult = await lobstersAdapter.fetch('rust', CONTEXT)
  assert.deepEqual(errResult, {
    items: [],
    note: 'lobsters timeout',
    source: 'lobsters',
    status: 'error',
  })
})
