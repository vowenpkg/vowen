import assert from 'node:assert/strict'
import test from 'node:test'

import {
  candidateKey,
  normalizeUrl,
  parseStreamKey,
  RRF_K,
  streamKeyOf,
  weightedRrf,
} from '../../../../../.vowen/scripts/researching-recency/lib/rank.mts'
import type {
  QueryPlan,
  SourceItem,
  SourceName,
} from '../../../../../.vowen/scripts/researching-recency/lib/types.mts'

function makeItem(overrides: Partial<SourceItem> = {}): SourceItem {
  return {
    itemId: 'item-1',
    source: 'hackernews',
    title: 'Default Title',
    body: 'Default body',
    url: 'https://example.com/default',
    engagement: {},
    snippet: 'Default snippet',
    metadata: {},
    ...overrides,
  }
}

function makePlan(overrides: Partial<QueryPlan> = {}): QueryPlan {
  return {
    intent: 'overview',
    freshnessMode: 'balancedRecent',
    rawTopic: 'typescript',
    subqueries: [
      {
        label: 'primary',
        searchQuery: 'typescript',
        rankingQuery: 'typescript',
        sources: ['hackernews', 'github', 'reddit', 'devto'],
        weight: 1,
      },
    ],
    sourceWeights: {},
    notes: [],
    ...overrides,
  }
}

test('exports RRF_K and round-trips stream keys', () => {
  assert.equal(RRF_K, 60)
  const key = streamKeyOf('core-topic', 'hackernews')
  assert.equal(key, 'core-topic hackernews')
  assert.deepEqual(parseStreamKey(key), {
    label: 'core-topic',
    source: 'hackernews',
  })
})

test('normalizeUrl canonicalizes hosts, tracking params, trailing slashes, and invalid URLs', () => {
  assert.equal(
    normalizeUrl(
      '  HTTPS://WWW.Example.com/posts/release///?utm_source=hn&ref=dev&utm_medium=social  ',
    ),
    'https://example.com/posts/release?ref=dev',
  )
  assert.equal(
    normalizeUrl('https://old.reddit.com/r/typescript/'),
    'https://reddit.com/r/typescript',
  )
  assert.equal(
    normalizeUrl('https://m.youtube.com/watch?v=123&utm_campaign=x'),
    'https://youtube.com/watch?v=123',
  )
  assert.equal(
    normalizeUrl('https://example.com/clean'),
    'https://example.com/clean',
  )
  assert.equal(normalizeUrl('  Not A Valid URL  '), 'not a valid url')
})

test('candidateKey uses normalized URL when present and source:itemId otherwise', () => {
  assert.equal(
    candidateKey(makeItem({ url: 'https://www.Example.com/post/?utm_id=1' })),
    'https://example.com/post',
  )
  assert.equal(
    candidateKey(makeItem({ source: 'github', itemId: 'repo-42', url: '' })),
    'github:repo-42',
  )
})

test('weightedRrf fuses duplicate URLs across streams, widens maxima, and promotes stronger display items', () => {
  const itemA = makeItem({
    itemId: 'hn-1',
    source: 'hackernews',
    title: 'Short HN title',
    url: 'https://www.example.com/post/?utm_source=hn',
    snippet: 'Short',
    localRelevance: 0.4,
    freshness: 0.5,
    engagementScore: undefined,
    sourceQuality: 0.5,
  })
  const itemAWeak = makeItem({
    itemId: 'hn-1',
    source: 'hackernews',
    title: 'Weaker duplicate',
    url: 'https://example.com/post',
    snippet: 'A much longer snippet that should still win the snippet slot',
    localRelevance: 0.2,
    freshness: 0.3,
    engagementScore: 0.7,
    sourceQuality: 0.4,
  })
  const itemAStronger = makeItem({
    itemId: 'gh-9',
    source: 'github',
    title: 'Stronger GitHub Title',
    url: 'https://example.com/post/',
    snippet: 'Tiny',
    localRelevance: 0.9,
    freshness: 0.8,
    engagementScore: 0.95,
    sourceQuality: 0.85,
  })
  const itemAFallback = makeItem({
    itemId: 'devto-3',
    source: 'devto',
    title: 'Fallback relevance item',
    url: 'https://example.com/post',
    snippet: 'A much longer fallback snippet with many words that wins',
    relevanceFallback: 0.3,
    engagementScore: undefined,
  })
  const itemDefaults = makeItem({
    itemId: 'hn-2',
    source: 'hackernews',
    title: 'Default scores item',
    url: 'https://example.com/defaults',
  })

  const plan = makePlan({
    subqueries: [
      {
        label: 'primary',
        searchQuery: 'ts',
        rankingQuery: 'ts',
        sources: ['hackernews', 'github', 'devto'],
        weight: 1.5,
      },
      {
        label: 'secondary',
        searchQuery: 'ts guide',
        rankingQuery: 'ts guide',
        sources: ['hackernews'],
        weight: 0.5,
      },
    ],
    sourceWeights: { hackernews: 2 },
  })

  const streams = new Map<string, SourceItem[]>([
    [streamKeyOf('unknown', 'hackernews'), [itemA]],
    [streamKeyOf('primary', 'hackernews'), [itemA, itemDefaults]],
    [streamKeyOf('secondary', 'hackernews'), [itemAWeak]],
    [streamKeyOf('primary', 'github'), [itemAStronger]],
    [streamKeyOf('primary', 'devto'), [itemAFallback]],
  ])

  const pool = weightedRrf(streams, plan, 10)
  assert.equal(pool.length, 2)

  const fused = pool.find(c => c.candidateId === 'https://example.com/post')!
  assert.equal(fused.itemId, 'gh-9')
  assert.equal(fused.source, 'github')
  assert.equal(fused.title, 'Stronger GitHub Title')
  assert.equal(
    fused.snippet,
    'A much longer fallback snippet with many words that wins',
  )
  assert.equal(fused.localRelevance, 0.9)
  assert.equal(fused.freshness, 0.8)
  assert.equal(fused.engagement, 0.95)
  assert.equal(fused.sourceQuality, 0.85)
  assert.deepEqual(fused.subqueryLabels, ['primary', 'secondary'])
  assert.deepEqual(fused.sources, ['hackernews', 'github', 'devto'])
  // hn-1 appeared twice, gh-9 once, devto-3 once -> 3 distinct sourceItems
  assert.equal(fused.sourceItems.length, 3)
  assert.equal(fused.nativeRanks['primary:hackernews'], 1)
  assert.equal(fused.nativeRanks['secondary:hackernews'], 1)
  assert.equal(fused.nativeRanks['primary:github'], 1)
  assert.equal(fused.nativeRanks['primary:devto'], 1)

  const expectedScore =
    (1.5 * 2) / (RRF_K + 1) +
    (0.5 * 2) / (RRF_K + 1) +
    (1.5 * 1) / (RRF_K + 1) +
    (1.5 * 1) / (RRF_K + 1)
  assert.ok(Math.abs(fused.rrfScore - expectedScore) < 1e-12)

  const defaults = pool.find(
    c => c.candidateId === 'https://example.com/defaults',
  )!
  assert.equal(defaults.localRelevance, 0)
  assert.equal(defaults.freshness, 0)
  assert.equal(defaults.sourceQuality, 0.6)
  assert.equal(defaults.engagement, undefined)
})

test('weightedRrf uses relevanceFallback and promotes engagement from undefined or preserves higher', () => {
  const first = makeItem({
    itemId: 'a',
    source: 'hackernews',
    url: 'https://example.com/same',
    relevanceFallback: 0.65,
    engagementScore: 0.8,
    snippet: 'longer snippet words here',
  })
  const second = makeItem({
    itemId: 'b',
    source: 'reddit',
    url: 'https://example.com/same',
    localRelevance: 0.1,
    engagementScore: 0.4,
    snippet: 'short',
  })

  const plan = makePlan()
  const streams = new Map<string, SourceItem[]>([
    [streamKeyOf('primary', 'hackernews'), [first]],
    [streamKeyOf('primary', 'reddit'), [second]],
  ])

  const [candidate] = weightedRrf(streams, plan, 5)
  assert.ok(candidate)
  assert.equal(candidate.localRelevance, 0.65)
  assert.equal(candidate.engagement, 0.8)
  assert.equal(candidate.itemId, 'a')
  assert.equal(candidate.snippet, 'longer snippet words here')
})

test('weightedRrf enforces per-author cap of 3 and resolves author from merged items', () => {
  // First item has no author, second merged item supplies the author.
  const noAuthorFirst = makeItem({
    itemId: '1',
    source: 'hackernews',
    url: 'https://example.com/p1',
    localRelevance: 0.9,
  })
  const authoredMerge = makeItem({
    itemId: '1b',
    source: 'github',
    url: 'https://example.com/p1',
    author: '  Alice  ',
    localRelevance: 0.8,
  })
  const aliceItems = [2, 3, 4].map(n =>
    makeItem({
      itemId: String(n),
      source: 'hackernews',
      url: `https://example.com/p${n}`,
      author: 'alice',
      localRelevance: 0.9 - n * 0.05,
    }),
  )
  const anonymousItems = [5, 6].map(n =>
    makeItem({
      itemId: String(n),
      source: 'hackernews',
      url: `https://example.com/p${n}`,
      localRelevance: 0.5,
    }),
  )

  const plan = makePlan()
  const streams = new Map<string, SourceItem[]>([
    [
      streamKeyOf('primary', 'hackernews'),
      [noAuthorFirst, ...aliceItems, ...anonymousItems],
    ],
    [streamKeyOf('primary', 'github'), [authoredMerge]],
  ])

  const pool = weightedRrf(streams, plan, 10)
  const aliceUrls = pool
    .filter(c =>
      c.sourceItems.some(i => i.author?.trim().toLowerCase() === 'alice'),
    )
    .map(c => c.candidateId)
  assert.deepEqual(aliceUrls, [
    'https://example.com/p1',
    'https://example.com/p2',
    'https://example.com/p3',
  ])
  // Anonymous items should not be capped
  assert.ok(pool.some(c => c.candidateId === 'https://example.com/p5'))
  assert.ok(pool.some(c => c.candidateId === 'https://example.com/p6'))
})

test('weightedRrf diversifies qualifying sources, excludes low-relevance reservations, and truncates to poolLimit', () => {
  // hackernews has 4 high-relevance items (ranks 1..4)
  // lobsters has 2 items with localRelevance >= 0.25 at lower RRF scores (ranks 5..6, lower sourceWeight)
  // devto has 1 item below 0.25 relevance threshold
  const hnItems = [1, 2, 3, 4].map(n =>
    makeItem({
      itemId: `hn-${n}`,
      source: 'hackernews',
      title: `HN ${n}`,
      url: `https://news.ycombinator.com/item?id=${n}`,
      localRelevance: 0.8,
    }),
  )
  const lobstersItems = [1, 2].map(n =>
    makeItem({
      itemId: `lob-${n}`,
      source: 'lobsters',
      title: `Lobsters ${n}`,
      url: `https://lobste.rs/s/${n}`,
      localRelevance: 0.3,
    }),
  )
  const devtoLow = makeItem({
    itemId: 'dev-low',
    source: 'devto',
    title: 'Low relevance devto',
    url: 'https://dev.to/low',
    localRelevance: 0.2,
  })

  const plan = makePlan({
    sourceWeights: {
      hackernews: 5,
      lobsters: 0.5,
      devto: 0.1,
    },
  })
  const streams = new Map<string, SourceItem[]>([
    [streamKeyOf('primary', 'hackernews'), hnItems],
    [streamKeyOf('primary', 'lobsters'), lobstersItems],
    [streamKeyOf('primary', 'devto'), [devtoLow]],
  ])

  // With poolLimit=4: 2 reserved for hackernews + 2 reserved for lobsters = 4
  const diversified = weightedRrf(streams, plan, 4)
  assert.equal(diversified.length, 4)
  assert.equal(diversified.filter(c => c.source === 'lobsters').length, 2)
  assert.equal(diversified.filter(c => c.source === 'hackernews').length, 2)

  // With poolLimit=5: 4 reserved + 1 from remainder (HN #3 beats devtoLow)
  const withRemainder = weightedRrf(streams, plan, 5)
  assert.equal(withRemainder.length, 5)
  assert.equal(withRemainder.filter(c => c.source === 'devto').length, 0)

  // With poolLimit=1: reserved has >1 items, sliced to 1
  const truncated = weightedRrf(streams, plan, 1)
  assert.equal(truncated.length, 1)
})

test('weightedRrf applies full deterministic tiebreak order (rrf, relevance, freshness, source, title)', () => {
  const build = (
    id: string,
    source: SourceName,
    title: string,
    localRelevance: number,
    freshness: number,
  ): SourceItem =>
    makeItem({
      itemId: id,
      source,
      title,
      url: `https://example.com/${id}`,
      localRelevance,
      freshness,
    })

  // Put all items at rank 1 of equal-weight subqueries so rrfScore is identical.
  const plan = makePlan({
    subqueries: [
      {
        label: 'q1',
        searchQuery: 'a',
        rankingQuery: 'a',
        sources: ['hackernews'],
        weight: 1,
      },
      {
        label: 'q2',
        searchQuery: 'b',
        rankingQuery: 'b',
        sources: ['hackernews'],
        weight: 1,
      },
      {
        label: 'q3',
        searchQuery: 'c',
        rankingQuery: 'c',
        sources: ['github'],
        weight: 1,
      },
      {
        label: 'q4',
        searchQuery: 'd',
        rankingQuery: 'd',
        sources: ['hackernews'],
        weight: 1,
      },
      {
        label: 'q5',
        searchQuery: 'e',
        rankingQuery: 'e',
        sources: ['hackernews'],
        weight: 1,
      },
    ],
  })

  const streams = new Map<string, SourceItem[]>([
    // Highest relevance
    [
      streamKeyOf('q1', 'hackernews'),
      [build('rel-high', 'hackernews', 'Z', 0.9, 0.1)],
    ],
    // Same relevance 0.5, higher freshness
    [
      streamKeyOf('q2', 'hackernews'),
      [build('fresh-high', 'hackernews', 'Z', 0.5, 0.9)],
    ],
    // Same relevance 0.5, freshness 0.5, source 'github' < 'hackernews'
    [streamKeyOf('q3', 'github'), [build('src-gh', 'github', 'Z', 0.5, 0.5)]],
    // Same relevance 0.5, freshness 0.5, source 'hackernews', title 'Alpha' < 'Beta'
    [
      streamKeyOf('q4', 'hackernews'),
      [build('title-b', 'hackernews', 'Beta', 0.5, 0.5)],
    ],
    [
      streamKeyOf('q5', 'hackernews'),
      [build('title-a', 'hackernews', 'Alpha', 0.5, 0.5)],
    ],
  ])

  const pool = weightedRrf(streams, plan, 10)
  assert.deepEqual(
    pool.map(c => c.itemId),
    ['rel-high', 'fresh-high', 'src-gh', 'title-a', 'title-b'],
  )
})
