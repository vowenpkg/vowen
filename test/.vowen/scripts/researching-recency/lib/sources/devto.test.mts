import assert from 'node:assert/strict'
import test, { mock } from 'node:test'

import {
  articlesUrl,
  devtoAdapter,
  tagsForQuery,
  toSourceItem,
} from '../../../../../../.vowen/scripts/researching-recency/lib/sources/devto.mts'
import type { FetchContext } from '../../../../../../.vowen/scripts/researching-recency/lib/types.mts'

const CONTEXT: FetchContext = {
  days: 30,
  now: Date.parse('2026-11-29T00:00:00.000Z'),
  perStream: 2,
}

test('tagsForQuery matches known tags and falls back to programming', () => {
  assert.deepEqual(tagsForQuery('TypeScript, React & Node!'), [
    'node',
    'react',
    'typescript',
  ])
  assert.deepEqual(tagsForQuery('obscure-unmatched-topic'), ['programming'])
  assert.deepEqual(tagsForQuery('   '), ['programming'])
})

test('articlesUrl formats dev.to Forem articles endpoint', () => {
  assert.equal(
    articlesUrl('typescript', 15),
    'https://dev.to/api/articles?tag=typescript&per_page=15&top=30',
  )
})

test('toSourceItem maps full and fallback dev.to articles', () => {
  const full = toSourceItem({
    comments_count: 14,
    description: 'Deep dive into TS',
    id: 42,
    positive_reactions_count: 50,
    public_reactions_count: 88,
    published_at: '2026-11-25T10:00:00Z',
    tag_list: ['typescript', 'node'],
    title: 'TS Patterns',
    url: 'https://dev.to/alice/ts-patterns',
    user: { name: 'Alice', username: 'alice_dev' },
  })
  assert.deepEqual(full, {
    author: 'Alice',
    body: 'Deep dive into TS',
    container: 'dev.to',
    engagement: { comments: 14, reactions: 88 },
    itemId: '42',
    metadata: { tags: ['typescript', 'node'] },
    publishedAt: '2026-11-25T10:00:00Z',
    snippet: 'Deep dive into TS',
    source: 'devto',
    title: 'TS Patterns',
    url: 'https://dev.to/alice/ts-patterns',
  })

  const fallback = toSourceItem({
    positive_reactions_count: 19,
    title: 'Fallback Title',
    user: { username: 'bob_dev' },
  })
  assert.equal(fallback.author, 'bob_dev')
  assert.equal(fallback.engagement['reactions'], 19)
  assert.equal(fallback.snippet, 'Fallback Title')
  assert.equal(fallback.itemId, '')

  const empty = toSourceItem({})
  assert.deepEqual(empty, {
    author: undefined,
    body: '',
    container: 'dev.to',
    engagement: { comments: 0, reactions: 0 },
    itemId: '',
    metadata: { tags: [] },
    publishedAt: undefined,
    snippet: '',
    source: 'devto',
    title: '',
    url: '',
  })
})

test('devtoAdapter exposes source metadata and is always available', () => {
  assert.equal(devtoAdapter.source, 'devto')
  assert.equal(devtoAdapter.isAvailable(), true)
})

test('devtoAdapter.fetch deduplicates across tags, slices to perStream, and handles non-arrays', async () => {
  const requestedUrls: string[] = []
  mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input)
    requestedUrls.push(url)
    if (url.includes('tag=node')) {
      return new Response(
        JSON.stringify([{ id: 1, title: 'Node One' }, { title: 'Missing Id' }]),
        { status: 200 },
      )
    }
    if (url.includes('tag=typescript')) {
      return new Response(
        JSON.stringify([
          { id: 1, title: 'Node One Duplicate' },
          { id: 2, title: 'TS Two' },
        ]),
        { status: 200 },
      )
    }
    return new Response('{"unexpected":true}', { status: 200 })
  })

  const multiTagResult = await devtoAdapter.fetch('node typescript', CONTEXT)
  assert.equal(multiTagResult.status, 'ok')
  assert.equal(multiTagResult.source, 'devto')
  assert.deepEqual(
    multiTagResult.items.map(item => item.itemId),
    ['1', ''],
  )
  assert.equal(requestedUrls.length, 2)

  const nonArrayResult = await devtoAdapter.fetch('unknown query', CONTEXT)
  assert.deepEqual(nonArrayResult, {
    items: [],
    source: 'devto',
    status: 'ok',
  })
})

test('devtoAdapter.fetch returns error status when HTTP request fails', async () => {
  mock.method(globalThis, 'fetch', async () => {
    return new Response('server down', {
      status: 500,
      statusText: 'Internal Server Error',
    })
  })

  const result = await devtoAdapter.fetch('rust', CONTEXT)
  assert.equal(result.source, 'devto')
  assert.equal(result.status, 'error')
  assert.deepEqual(result.items, [])
  assert.match(result.note ?? '', /HTTP 500/)
})
