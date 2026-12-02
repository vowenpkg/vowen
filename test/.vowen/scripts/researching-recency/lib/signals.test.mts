import assert from 'node:assert/strict'
import test from 'node:test'

import { prepareQuery } from '../../../../../.vowen/scripts/researching-recency/lib/relevance.mts'
import {
  SOURCE_QUALITY,
  annotateStream,
  engagementRaw,
  freshness,
  localRelevance,
  log1pSafe,
  normalize,
  recencyScore,
  sourceQuality,
} from '../../../../../.vowen/scripts/researching-recency/lib/signals.mts'
import type { SourceItem } from '../../../../../.vowen/scripts/researching-recency/lib/types.mts'

const NOW = Date.parse('2026-11-29T00:00:00.000Z')
const DAY_MS = 86_400_000

function makeItem(overrides: Partial<SourceItem> = {}): SourceItem {
  return {
    body: '',
    engagement: {},
    itemId: 'item-1',
    metadata: {},
    snippet: '',
    source: 'github',
    title: '',
    url: 'https://example.com/item-1',
    ...overrides,
  }
}

test('sourceQuality returns editorial weights and falls back to 0.6', () => {
  assert.equal(sourceQuality('web'), 1.0)
  assert.equal(sourceQuality('github'), SOURCE_QUALITY['github'])
  assert.equal(sourceQuality('lobsters'), 0.82)
  assert.equal(sourceQuality('hackernews'), 0.8)
  assert.equal(sourceQuality('devto'), 0.7)
  assert.equal(sourceQuality('x'), 0.68)
  assert.equal(sourceQuality('bluesky'), 0.66)
  assert.equal(sourceQuality('reddit'), 0.6)
  assert.equal(sourceQuality('unknown-source'), 0.6)
})

test('recencyScore handles missing, invalid, future, bounded, and stale dates', () => {
  assert.equal(recencyScore(undefined, NOW), 0)
  assert.equal(recencyScore('', NOW), 0)
  assert.equal(recencyScore('not-a-date', NOW), 0)

  const future = new Date(NOW + DAY_MS).toISOString()
  assert.equal(recencyScore(future, NOW), 100)

  const today = new Date(NOW).toISOString()
  assert.equal(recencyScore(today, NOW), 100)

  const fifteenDaysAgo = new Date(NOW - 15 * DAY_MS).toISOString()
  assert.equal(recencyScore(fifteenDaysAgo, NOW), 50)
  assert.equal(recencyScore(fifteenDaysAgo, NOW, 15), 0)

  const fortyDaysAgo = new Date(NOW - 40 * DAY_MS).toISOString()
  assert.equal(recencyScore(fortyDaysAgo, NOW), 0)
})

test('freshness applies strictRecent, evergreenOk, and balancedRecent curves', () => {
  const fifteenDaysAgo = new Date(NOW - 15 * DAY_MS).toISOString()
  const item = makeItem({ publishedAt: fifteenDaysAgo })

  assert.equal(freshness(item, NOW, 'strictRecent'), 50)
  assert.equal(freshness(item, NOW, 'evergreenOk'), 70)
  assert.equal(freshness(item, NOW, 'balancedRecent'), 50)
  assert.equal(freshness(item, NOW), 50)

  const unknownDateItem = makeItem({ publishedAt: undefined })
  assert.equal(freshness(unknownDateItem, NOW, 'strictRecent'), 0)
  assert.equal(freshness(unknownDateItem, NOW, 'evergreenOk'), 40)
  assert.equal(freshness(unknownDateItem, NOW, 'balancedRecent'), 10)
})

test('log1pSafe floors non-positive, undefined, and non-finite numbers to 0', () => {
  assert.equal(log1pSafe(undefined), 0)
  assert.equal(log1pSafe(0), 0)
  assert.equal(log1pSafe(-5), 0)
  assert.equal(log1pSafe(Number.NaN), 0)
  assert.equal(log1pSafe(Number.POSITIVE_INFINITY), 0)
  assert.equal(log1pSafe(Number.NEGATIVE_INFINITY), 0)
  assert.equal(log1pSafe(9), Math.log1p(9))
})

test('engagementRaw computes weighted, reddit, and generic engagement signals', () => {
  // Weighted sources: github, bluesky, devto, hackernews, lobsters, x
  assert.equal(engagementRaw(makeItem({ source: 'github' })), undefined)
  const ghScore = engagementRaw(
    makeItem({
      engagement: { comments: 3, reactions: 5, stars: 100 },
      source: 'github',
    }),
  )
  assert.equal(
    ghScore,
    0.5 * Math.log1p(100) + 0.3 * Math.log1p(5) + 0.2 * Math.log1p(3),
  )

  // Reddit engagement with and without topComments branches
  assert.equal(engagementRaw(makeItem({ source: 'reddit' })), undefined)
  assert.equal(
    engagementRaw(
      makeItem({
        engagement: {},
        metadata: { topComments: [] },
        source: 'reddit',
      }),
    ),
    undefined,
  )
  assert.equal(
    engagementRaw(
      makeItem({
        engagement: {},
        metadata: { topComments: [null] },
        source: 'reddit',
      }),
    ),
    undefined,
  )
  assert.equal(
    engagementRaw(
      makeItem({
        engagement: {},
        metadata: { topComments: [{ score: 'bad' }] },
        source: 'reddit',
      }),
    ),
    undefined,
  )
  const redditScore = engagementRaw(
    makeItem({
      engagement: { numComments: 10, score: 20, upvoteRatio: 0.9 },
      metadata: { topComments: [{ score: 15 }] },
      source: 'reddit',
    }),
  )
  assert.equal(
    redditScore,
    0.5 * Math.log1p(20) +
      0.35 * Math.log1p(10) +
      0.05 * (0.9 * 10) +
      0.1 * Math.log1p(15),
  )

  // Generic engagement (web or unconfigured source)
  assert.equal(engagementRaw(makeItem({ source: 'web' })), undefined)
  assert.equal(
    engagementRaw(makeItem({ engagement: { clicks: 0 }, source: 'web' })),
    undefined,
  )
  const webScore = engagementRaw(
    makeItem({ engagement: { clicks: 7, shares: 3 }, source: 'web' }),
  )
  assert.equal(webScore, (Math.log1p(7) + Math.log1p(3)) / 2)
})

test('normalize handles all-undefined, equal-values, and distinct min-max scaling', () => {
  assert.deepEqual(normalize([undefined, undefined]), [undefined, undefined])
  assert.deepEqual(normalize([undefined, 4, 4]), [undefined, 50, 50])
  assert.deepEqual(normalize([undefined, 1, 3, 5]), [undefined, 0, 50, 100])
})

test('localRelevance combines text, hashtags, and project-mode floor', () => {
  const plain = makeItem({
    body: 'Using node test runner cleanly',
    metadata: { hashtags: ['nodejs'] },
    snippet: '',
    title: 'Node test guide',
  })
  const plainScore = localRelevance(plain, 'node test')
  assert.ok(plainScore > 0)

  const lowOverlapProject = makeItem({
    body: 'Release notes v1.2.3',
    metadata: { labels: ['project-mode'] },
    title: 'Changelog',
  })
  assert.equal(localRelevance(lowOverlapProject, 'unrelated query'), 0.8)

  const prepared = prepareQuery('node test')
  const withLabelsNoProject = makeItem({
    metadata: { labels: ['bug'] },
    title: 'Unrelated title',
  })
  assert.equal(localRelevance(withLabelsNoProject, prepared), 0)
})

test('annotateStream populates scores, preserves caller array, and sorts descending', () => {
  const today = new Date(NOW).toISOString()
  const older = new Date(NOW - 20 * DAY_MS).toISOString()

  const lowItem = makeItem({
    body: 'Something else entirely',
    engagement: {},
    itemId: 'low',
    publishedAt: older,
    source: 'web',
    title: 'Other topic',
  })
  const highItem = makeItem({
    body: 'TypeScript signals scoring guide',
    engagement: { reactions: 50, stars: 200 },
    itemId: 'high',
    publishedAt: today,
    source: 'github',
    title: 'TypeScript signals',
  })

  const input = [lowItem, highItem]
  const sorted = annotateStream(
    input,
    'typescript signals',
    'balancedRecent',
    NOW,
  )

  // Caller array order is unchanged.
  assert.deepEqual(
    input.map(item => item.itemId),
    ['low', 'high'],
  )
  // Returned stream is sorted descending by localRankScore.
  assert.deepEqual(
    sorted.map(item => item.itemId),
    ['high', 'low'],
  )
  assert.equal(lowItem.engagementScore, undefined)
  assert.equal(highItem.engagementScore, 50)
  assert.equal(highItem.sourceQuality, 0.9)
  assert.equal(lowItem.sourceQuality, 1.0)
  assert.ok((highItem.localRankScore ?? 0) > (lowItem.localRankScore ?? 0))

  // Also test passing a PreparedQuery directly.
  const prepared = prepareQuery('typescript signals')
  const sortedPrepared = annotateStream(
    [lowItem, highItem],
    prepared,
    'strictRecent',
    NOW,
  )
  assert.equal(sortedPrepared[0]?.itemId, 'high')
})
