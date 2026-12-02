import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ADAPTERS,
  fetchAll,
} from '../../../../../.vowen/scripts/researching-recency/lib/fetch.mts'
import { streamKeyOf } from '../../../../../.vowen/scripts/researching-recency/lib/rank.mts'
import type {
  FetchContext,
  QueryPlan,
  SourceItem,
  SourceName,
} from '../../../../../.vowen/scripts/researching-recency/lib/types.mts'

const NOW = Date.parse('2026-11-29T00:00:00.000Z')

const CONTEXT: FetchContext = {
  days: 30,
  now: NOW,
  perStream: 10,
}

function makeItem(
  source: SourceName,
  itemId: string,
  title: string,
  body = '',
): SourceItem {
  return {
    itemId,
    source,
    title,
    body,
    url: `https://example.com/${source}/${itemId}`,
    publishedAt: '2026-11-28T00:00:00.000Z',
    engagement: { stars: 50, points: 50, score: 50, reactions: 50, likes: 50 },
    snippet: title,
    metadata: {},
  }
}

test('ADAPTERS registers all network sources and omits web', () => {
  assert.deepEqual(Object.keys(ADAPTERS).toSorted(), [
    'bluesky',
    'devto',
    'github',
    'hackernews',
    'lobsters',
    'reddit',
    'x',
  ])
  assert.equal(ADAPTERS['web'], undefined)
})

test('fetchAll skips web-only plans without invoking network adapters', async () => {
  const plan: QueryPlan = {
    intent: 'overview',
    freshnessMode: 'balancedRecent',
    rawTopic: 'rolldown',
    subqueries: [
      {
        label: 'web-only',
        searchQuery: 'rolldown',
        rankingQuery: 'rolldown',
        sources: ['web'],
        weight: 1,
      },
    ],
    sourceWeights: {},
    notes: [],
  }

  const outcome = await fetchAll(plan, CONTEXT)
  assert.equal(outcome.results.length, 0)
  assert.equal(outcome.streams.size, 0)
})

test('fetchAll fans out concurrently, filters low-relevance items, and keeps status results', async t => {
  const calls: Array<{ source: SourceName; query: string }> = []

  t.mock.method(ADAPTERS['github']!, 'fetch', async (query: string) => {
    calls.push({ source: 'github', query })
    return {
      source: 'github' as const,
      status: 'ok' as const,
      items: [
        makeItem('github', '1', 'Rolldown bundler v1.0', 'Rust JS bundler'),
        makeItem(
          'github',
          '2',
          'Unrelated gardening post',
          'Tomatoes and soil',
        ),
      ],
    }
  })

  t.mock.method(ADAPTERS['hackernews']!, 'fetch', async (query: string) => {
    calls.push({ source: 'hackernews', query })
    return {
      source: 'hackernews' as const,
      status: 'ok' as const,
      items: [
        makeItem('hackernews', '3', 'Cooking recipes', 'No match at all'),
      ],
    }
  })

  t.mock.method(ADAPTERS['reddit']!, 'fetch', async (query: string) => {
    calls.push({ source: 'reddit', query })
    return {
      source: 'reddit' as const,
      status: 'ok' as const,
      items: [
        makeItem('reddit', '4', 'Rolldown performance thread', 'Benchmarking'),
      ],
    }
  })

  t.mock.method(ADAPTERS['lobsters']!, 'fetch', async (query: string) => {
    calls.push({ source: 'lobsters', query })
    return {
      source: 'lobsters' as const,
      status: 'ok' as const,
      items: [makeItem('lobsters', '5', 'Rolldown migration guide')],
    }
  })

  t.mock.method(ADAPTERS['devto']!, 'fetch', async (query: string) => {
    calls.push({ source: 'devto', query })
    return {
      source: 'devto' as const,
      status: 'skipped' as const,
      items: [],
      note: 'skipped in test',
    }
  })

  t.mock.method(ADAPTERS['bluesky']!, 'fetch', async (query: string) => {
    calls.push({ source: 'bluesky', query })
    return {
      source: 'bluesky' as const,
      status: 'error' as const,
      items: [],
      note: 'mock error',
    }
  })

  const plan: QueryPlan = {
    intent: 'overview',
    freshnessMode: 'balancedRecent',
    rawTopic: 'rolldown',
    subqueries: [
      {
        label: 'core',
        searchQuery: 'rolldown',
        rankingQuery: 'rolldown bundler',
        sources: ['github', 'hackernews', 'reddit', 'lobsters', 'web'],
        weight: 1,
      },
      {
        label: 'social',
        searchQuery: 'rolldown js',
        rankingQuery: 'rolldown',
        sources: ['devto', 'bluesky'],
        weight: 0.8,
      },
    ],
    sourceWeights: {},
    notes: [],
  }

  const outcome = await fetchAll(plan, CONTEXT)
  assert.equal(calls.length, 6)
  assert.equal(outcome.results.length, 6)

  const githubStream = outcome.streams.get(streamKeyOf('core', 'github'))
  assert.ok(githubStream)
  assert.equal(githubStream.length, 1)
  assert.equal(githubStream[0]?.itemId, '1')
  assert.ok((githubStream[0]?.localRelevance ?? 0) > 0.05)

  // hackernews returned only irrelevant items -> dropped from streams, kept in results
  assert.equal(
    outcome.streams.get(streamKeyOf('core', 'hackernews')),
    undefined,
  )
  assert.equal(outcome.streams.get(streamKeyOf('core', 'reddit'))?.length, 1)
  assert.equal(outcome.streams.get(streamKeyOf('core', 'lobsters'))?.length, 1)
  // empty/skipped/error results have no streams
  assert.equal(outcome.streams.get(streamKeyOf('social', 'devto')), undefined)
  assert.equal(outcome.streams.get(streamKeyOf('social', 'bluesky')), undefined)
})
