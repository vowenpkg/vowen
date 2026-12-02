import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { errorMessage } from '../../../../../../.vowen/scripts/researching-recency/lib/sources/http.mts'
import type { FetchContext } from '../../../../../../.vowen/scripts/researching-recency/lib/types.mts'

const REDDIT_URL = new URL(
  '../../../../../../.vowen/scripts/researching-recency/lib/sources/reddit.mts',
  import.meta.url,
).href

interface MockState {
  calls: Array<{ options: unknown; url: string }>
  errorMessage: typeof errorMessage
  httpTextImpl: (url: string, options?: unknown) => Promise<string>
}

const MOCK_KEY = Symbol.for('vowen.test.researchingRecency.redditMockState')
const mockState: MockState = {
  calls: [],
  errorMessage,
  httpTextImpl: async () => '<feed></feed>',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:reddit-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.researchingRecency.redditMockState')]
          export const errorMessage = state.errorMessage
          export async function httpText(url, options) {
            state.calls.push({ url, options })
            return await state.httpTextImpl(url, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === REDDIT_URL && specifier === './http.mts') {
      return { shortCircuit: true, url: 'mock:reddit-http' }
    }
    return nextResolve(specifier, context)
  },
})

const { DEFAULT_SUBREDDITS, parseFeed, redditAdapter, searchFeedUrl } =
  await import('../../../../../../.vowen/scripts/researching-recency/lib/sources/reddit.mts')

test.after(() => {
  hooks.deregister()
})

function resetMock(
  impl: MockState['httpTextImpl'] = async () => '<feed></feed>',
): void {
  mockState.calls.length = 0
  mockState.httpTextImpl = impl
}

const BASE_CONTEXT: FetchContext = {
  days: 7,
  now: Date.parse('2026-06-15T12:00:00.000Z'),
  perStream: 2,
}

test('searchFeedUrl chooses week/month/year window and encodes subreddit', () => {
  const week = new URL(
    searchFeedUrl('ExperiencedDevs', 'node test', { ...BASE_CONTEXT, days: 7 }),
  )
  assert.equal(
    week.origin + week.pathname,
    'https://www.reddit.com/r/ExperiencedDevs/search.rss',
  )
  assert.equal(week.searchParams.get('q'), 'node test')
  assert.equal(week.searchParams.get('restrict_sr'), '1')
  assert.equal(week.searchParams.get('sort'), 'top')
  assert.equal(week.searchParams.get('t'), 'week')
  assert.equal(week.searchParams.get('limit'), '2')

  const month = new URL(
    searchFeedUrl('webdev', 'css', { ...BASE_CONTEXT, days: 30 }),
  )
  assert.equal(month.searchParams.get('t'), 'month')

  const year = new URL(
    searchFeedUrl('a/b', 'rust', { ...BASE_CONTEXT, days: 90 }),
  )
  assert.equal(year.pathname, '/r/a%2Fb/search.rss')
  assert.equal(year.searchParams.get('t'), 'year')
})

test('parseFeed parses Atom entries, strips HTML, decodes entities, and handles missing fields', () => {
  assert.deepEqual(parseFeed('<feed></feed>', 'programming'), [])

  const longText = 'x'.repeat(300)
  const xml = `
    <feed>
      <entry>
        <id>t3_abc</id>
        <title>A &amp; B &lt;3&gt; &quot;hi&quot; &#39;yo&#39;</title>
        <author><name>/u/alice</name></author>
        <published>2026-06-14T00:00:00Z</published>
        <link href="https://www.reddit.com/r/programming/comments/abc?a=1&amp;b=2" />
        <content type="html">&lt;p&gt;Hello   &lt;b&gt;world&lt;/b&gt;\n${longText}&lt;/p&gt;</content>
      </entry>
      <entry>
        <id>t3_def</id>
        <title>Fallback updated</title>
        <updated>2026-06-13T00:00:00Z</updated>
      </entry>
    </feed>
  `
  const items = parseFeed(xml, 'programming')
  assert.equal(items.length, 2)

  const first = items[0]!
  assert.equal(Object.getPrototypeOf(first), null)
  assert.deepEqual(
    { ...first },
    {
      author: 'alice',
      body: `Hello world ${longText}`,
      container: 'r/programming',
      engagement: {},
      itemId: 't3_abc',
      metadata: { subreddit: 'programming' },
      publishedAt: '2026-06-14T00:00:00Z',
      snippet: `Hello world ${longText}`.slice(0, 280),
      source: 'reddit',
      title: `A & B <3> "hi" 'yo'`,
      url: 'https://www.reddit.com/r/programming/comments/abc?a=1&b=2',
    },
  )
  assert.equal(first.snippet.length, 280)

  const second = items[1]!
  assert.equal(Object.getPrototypeOf(second), null)
  assert.deepEqual(
    { ...second },
    {
      author: undefined,
      body: '',
      container: 'r/programming',
      engagement: {},
      itemId: 't3_def',
      metadata: { subreddit: 'programming' },
      publishedAt: '2026-06-13T00:00:00Z',
      snippet: '',
      source: 'reddit',
      title: 'Fallback updated',
      url: '',
    },
  )
})

test('redditAdapter queries DEFAULT_SUBREDDITS, deduplicates, slices to perStream, and handles errors', async () => {
  assert.equal(redditAdapter.source, 'reddit')
  assert.equal(redditAdapter.isAvailable(), true)
  assert.deepEqual(DEFAULT_SUBREDDITS, [
    'programming',
    'ExperiencedDevs',
    'webdev',
  ])

  resetMock(async url => {
    if (url.includes('/r/programming/')) {
      return '<feed><entry><id>id-1</id><title>One</title></entry></feed>'
    }
    if (url.includes('/r/ExperiencedDevs/')) {
      return '<feed><entry><id>id-1</id><title>Dup</title></entry><entry><id>id-2</id><title>Two</title></entry></feed>'
    }
    return '<feed><entry><id>id-3</id><title>Three</title></entry></feed>'
  })

  const ok = await redditAdapter.fetch('vowen', BASE_CONTEXT)
  assert.equal(ok.source, 'reddit')
  assert.equal(ok.status, 'ok')
  assert.equal(mockState.calls.length, 3)
  assert.deepEqual(mockState.calls[0]!.options, {
    headers: { 'User-Agent': 'researching-recency/1.0 (vowen research skill)' },
    timeout: 30_000,
  })
  assert.deepEqual(
    ok.items.map(item => item.itemId),
    ['id-1', 'id-2'],
  )

  resetMock(async () => {
    throw new Error('HTTP 403: Forbidden')
  })
  const errResult = await redditAdapter.fetch('vowen', BASE_CONTEXT)
  assert.deepEqual(errResult, {
    items: [],
    note: 'HTTP 403: Forbidden',
    source: 'reddit',
    status: 'error',
  })
})
