import assert from 'node:assert/strict'
import test from 'node:test'

import '../../../../../.vowen/scripts/researching-recency/lib/types.mts'
import type {
  Candidate,
  FetchContext,
  FreshnessMode,
  PreparedQuery,
  QueryPlan,
  SourceAdapter,
  SourceItem,
  SourceName,
  SourceResult,
  SubQuery,
  XHandles,
} from '../../../../../.vowen/scripts/researching-recency/lib/types.mts'

test('types module exports valid runtime-free contracts', () => {
  const source: SourceName = 'web'
  const freshnessMode: FreshnessMode = 'balancedRecent'
  const xHandles: XHandles = {
    allowed: ['alice'],
    excluded: ['bob'],
  }
  const subquery: SubQuery = {
    label: 'q1',
    searchQuery: 'node test',
    rankingQuery: 'node test',
    sources: [source, 'x'],
    weight: 1,
  }
  const plan: QueryPlan = {
    intent: 'overview',
    freshnessMode,
    rawTopic: 'node test',
    subqueries: [subquery],
    sourceWeights: { web: 1 },
    notes: [],
    xHandles,
  }
  const prepared: PreparedQuery = {
    raw: 'node test',
    queryTokens: new Set(['node', 'test']),
    informativeQueryTokens: new Set(['node', 'test']),
    normalizedPhrase: 'node test',
  }
  const item: SourceItem = {
    itemId: 'https://example.com',
    source: 'web',
    title: 'Example',
    body: 'Body',
    url: 'https://example.com',
    engagement: {},
    snippet: 'Body',
    metadata: {},
  }
  const candidate: Candidate = {
    candidateId: 'c1',
    itemId: item.itemId,
    source: item.source,
    title: item.title,
    url: item.url,
    snippet: item.snippet,
    subqueryLabels: ['q1'],
    nativeRanks: { 'q1:web': 1 },
    localRelevance: 1,
    freshness: 1,
    engagement: undefined,
    sourceQuality: 1,
    rrfScore: 0.5,
    sources: ['web'],
    sourceItems: [item],
  }
  const context: FetchContext = {
    days: 30,
    now: 1_700_000_000_000,
    perStream: 10,
    xHandles,
  }
  const result: SourceResult = {
    source: 'web',
    status: 'ok',
    items: [item],
  }
  const adapter: SourceAdapter = {
    source: 'web',
    isAvailable: () => true,
    fetch: async () => result,
  }

  assert.equal(plan.subqueries.length, 1)
  assert.equal(prepared.queryTokens.size, 2)
  assert.equal(candidate.sourceItems[0]?.itemId, 'https://example.com')
  assert.equal(context.perStream, 10)
  assert.equal(adapter.isAvailable(), true)
})
