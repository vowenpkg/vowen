import assert from 'node:assert/strict'
import process from 'node:process'
import test, { mock } from 'node:test'

import {
  blueskyAdapter,
  postWebUrl,
  searchUrl,
  toSourceItem,
} from '../../../../../../.vowen/scripts/researching-recency/lib/sources/bluesky.mts'
import type { FetchContext } from '../../../../../../.vowen/scripts/researching-recency/lib/types.mts'

const CONTEXT: FetchContext = {
  days: 30,
  now: Date.parse('2026-11-29T00:00:00.000Z'),
  perStream: 5,
}

function saveBlueskyEnv(t: test.TestContext): void {
  const originalHandle = process.env['BSKY_HANDLE']
  const originalPassword = process.env['BSKY_APP_PASSWORD']
  t.after(() => {
    if (originalHandle === undefined) {
      delete process.env['BSKY_HANDLE']
    } else {
      process.env['BSKY_HANDLE'] = originalHandle
    }
    if (originalPassword === undefined) {
      delete process.env['BSKY_APP_PASSWORD']
    } else {
      process.env['BSKY_APP_PASSWORD'] = originalPassword
    }
  })
}

test('postWebUrl converts at:// URIs using author handle or DID fallback', () => {
  assert.equal(postWebUrl({}), '')
  assert.equal(postWebUrl({ uri: 'https://bsky.app/not-at-uri' }), '')
  assert.equal(
    postWebUrl({
      author: { handle: 'alice.bsky.social' },
      uri: 'at://did:plc:abc123/app.bsky.feed.post/rkey42',
    }),
    'https://bsky.app/profile/alice.bsky.social/post/rkey42',
  )
  assert.equal(
    postWebUrl({
      uri: 'at://did:plc:abc123/app.bsky.feed.post/rkey42',
    }),
    'https://bsky.app/profile/did:plc:abc123/post/rkey42',
  )
})

test('toSourceItem maps full and minimal Bluesky posts', () => {
  const longText = 'x'.repeat(150)
  const full = toSourceItem({
    author: { displayName: 'Alice', handle: 'alice.bsky.social' },
    cid: 'cid-1',
    likeCount: 12,
    quoteCount: 2,
    record: { createdAt: '2026-11-20T12:00:00Z', text: longText },
    replyCount: 3,
    repostCount: 4,
    uri: 'at://did:plc:abc123/app.bsky.feed.post/rkey42',
  })
  assert.deepEqual(full, {
    author: 'alice.bsky.social',
    body: longText,
    container: 'Bluesky',
    engagement: { likes: 12, quotes: 2, replies: 3, reposts: 4 },
    itemId: 'at://did:plc:abc123/app.bsky.feed.post/rkey42',
    metadata: {},
    publishedAt: '2026-11-20T12:00:00Z',
    snippet: longText,
    source: 'bluesky',
    title: longText.slice(0, 120),
    url: 'https://bsky.app/profile/alice.bsky.social/post/rkey42',
  })

  const cidFallback = toSourceItem({ cid: 'cid-only' })
  assert.equal(cidFallback.itemId, 'cid-only')

  const empty = toSourceItem({})
  assert.deepEqual(empty, {
    author: undefined,
    body: '',
    container: 'Bluesky',
    engagement: { likes: 0, quotes: 0, replies: 0, reposts: 0 },
    itemId: '',
    metadata: {},
    publishedAt: undefined,
    snippet: '',
    source: 'bluesky',
    title: '',
    url: '',
  })
})

test('searchUrl builds encoded Bluesky searchPosts URL', () => {
  assert.equal(
    searchUrl('node test', 10),
    'https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts?q=node+test&sort=top&limit=10',
  )
})

test('blueskyAdapter reports availability and skips when credentials are absent', async t => {
  saveBlueskyEnv(t)
  delete process.env['BSKY_HANDLE']
  delete process.env['BSKY_APP_PASSWORD']

  assert.equal(blueskyAdapter.source, 'bluesky')
  assert.equal(blueskyAdapter.isAvailable(), false)

  const skipped = await blueskyAdapter.fetch('typescript', CONTEXT)
  assert.deepEqual(skipped, {
    items: [],
    note: 'set BSKY_HANDLE + BSKY_APP_PASSWORD to enable Bluesky',
    source: 'bluesky',
    status: 'skipped',
  })

  process.env['BSKY_HANDLE'] = 'alice.bsky.social'
  assert.equal(blueskyAdapter.isAvailable(), false)

  process.env['BSKY_APP_PASSWORD'] = 'app-pass'
  assert.equal(blueskyAdapter.isAvailable(), true)
})

test('blueskyAdapter.fetch authenticates and maps search results', async t => {
  saveBlueskyEnv(t)
  process.env['BSKY_HANDLE'] = 'alice.bsky.social'
  process.env['BSKY_APP_PASSWORD'] = 'secret-pass'

  const calls: Array<{ init: RequestInit | undefined; url: string }> = []
  let callIndex = 0
  mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ init, url: String(input) })
      const current = callIndex
      callIndex += 1
      if (current === 0) {
        return new Response(JSON.stringify({ accessJwt: 'jwt-token-123' }), {
          status: 200,
        })
      }
      return new Response(
        JSON.stringify({
          posts: [
            {
              author: { handle: 'bob.bsky.social' },
              likeCount: 5,
              record: {
                createdAt: '2026-11-28T00:00:00Z',
                text: 'Great release',
              },
              uri: 'at://did:plc:bob/app.bsky.feed.post/post1',
            },
          ],
        }),
        { status: 200 },
      )
    },
  )

  const result = await blueskyAdapter.fetch('great release', CONTEXT)
  assert.equal(result.status, 'ok')
  assert.equal(result.source, 'bluesky')
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0]?.title, 'Great release')
  assert.equal(calls.length, 2)
  assert.equal(
    calls[0]?.url,
    'https://bsky.social/xrpc/com.atproto.server.createSession',
  )
  assert.equal(calls[0]?.init?.method, 'POST')
  assert.equal(
    (calls[1]?.init?.headers as Record<string, string> | undefined)?.[
      'Authorization'
    ],
    'Bearer jwt-token-123',
  )
})

test('blueskyAdapter.fetch handles missing accessJwt, missing posts, and non-object responses', async t => {
  saveBlueskyEnv(t)
  process.env['BSKY_HANDLE'] = 'alice.bsky.social'
  process.env['BSKY_APP_PASSWORD'] = 'secret-pass'

  let step = 0
  mock.method(globalThis, 'fetch', async () => {
    const current = step
    step += 1
    if (current % 2 === 0) {
      return new Response(JSON.stringify({}), { status: 200 })
    }
    if (current === 1) {
      return new Response(JSON.stringify({}), { status: 200 })
    }
    return new Response('null', { status: 200 })
  })

  const emptyObjResult = await blueskyAdapter.fetch('query', CONTEXT)
  assert.deepEqual(emptyObjResult, {
    items: [],
    source: 'bluesky',
    status: 'ok',
  })

  const nullResult = await blueskyAdapter.fetch('query', CONTEXT)
  assert.deepEqual(nullResult, {
    items: [],
    source: 'bluesky',
    status: 'ok',
  })
})

test('blueskyAdapter.fetch catches errors and returns status error', async t => {
  saveBlueskyEnv(t)
  process.env['BSKY_HANDLE'] = 'alice.bsky.social'
  process.env['BSKY_APP_PASSWORD'] = 'secret-pass'

  mock.method(globalThis, 'fetch', async () => {
    throw new Error('network unreachable')
  })

  const result = await blueskyAdapter.fetch('query', CONTEXT)
  assert.equal(result.source, 'bluesky')
  assert.equal(result.status, 'error')
  assert.deepEqual(result.items, [])
  assert.match(result.note ?? '', /network unreachable|request failed/i)
})
