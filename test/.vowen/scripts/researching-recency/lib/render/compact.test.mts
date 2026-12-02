import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BADGE_PREFIX,
  EVIDENCE_CLOSE,
  EVIDENCE_OPEN,
  FOOTER_CLOSE,
  FOOTER_OPEN,
} from '../../../../../../.vowen/scripts/researching-recency/lib/markers.mts'
import {
  renderBadge,
  renderCompact,
} from '../../../../../../.vowen/scripts/researching-recency/lib/render/compact.mts'
import type {
  Candidate,
  SourceResult,
} from '../../../../../../.vowen/scripts/researching-recency/lib/types.mts'

function makeCandidate(overrides: Partial<Candidate> = {}): Candidate {
  return {
    candidateId: 'https://example.com/post',
    itemId: 'item-1',
    source: 'hackernews',
    title: 'Post Title',
    url: 'https://example.com/post',
    snippet: 'Detailed post snippet',
    subqueryLabels: ['primary'],
    nativeRanks: { 'primary:hackernews': 1 },
    localRelevance: 0.876,
    freshness: 0.9,
    engagement: 0.8,
    sourceQuality: 0.7,
    rrfScore: 0.03216,
    sources: ['hackernews'],
    sourceItems: [
      {
        itemId: 'item-1',
        source: 'hackernews',
        title: 'Post Title',
        body: 'Body text',
        url: 'https://example.com/post',
        container: 'Hacker News',
        publishedAt: '2026-11-28T12:00:00Z',
        engagement: { points: 186, comments: 122, zeroField: 0 },
        snippet: 'Detailed post snippet',
        metadata: {},
      },
    ],
    ...overrides,
  }
}

test('renderBadge formats the badge line with synced date', () => {
  assert.equal(renderBadge('2026-11-29'), `${BADGE_PREFIX} · synced 2026-11-29`)
})

test('renderCompact renders header, evidence rows with engagement and truncated snippets, and footer', () => {
  const longSnippet = 'x'.repeat(450)
  const fullCandidate = makeCandidate({ snippet: longSnippet })
  const bareCandidate = makeCandidate({
    candidateId: 'reddit:rss-1',
    itemId: 'rss-1',
    source: 'reddit',
    title: 'Identical Title',
    url: 'https://reddit.com/r/rust/1',
    snippet: 'Identical Title',
    localRelevance: 0.5,
    rrfScore: 0.01,
    sources: ['reddit'],
    sourceItems: [],
  })

  const results: SourceResult[] = [
    { source: 'hackernews', status: 'ok', items: [] },
    { source: 'reddit', status: 'skipped', items: [], note: 'disabled' },
    { source: 'github', status: 'error', items: [], note: 'timeout' },
  ]

  const output = renderCompact({
    candidates: [fullCandidate, bareCandidate],
    results,
    topic: 'Rust async',
    syncedDate: '2026-11-29',
    fromDate: '2026-10-30',
    savedPath: '/tmp/brief.md',
  })

  assert.ok(output.startsWith(`${BADGE_PREFIX} · synced 2026-11-29`))
  assert.ok(output.includes('Topic: Rust async'))
  assert.ok(
    output.includes(
      'Window: 2026-10-30 to 2026-11-29 · active sources: hackernews',
    ),
  )
  assert.ok(output.includes(EVIDENCE_OPEN))
  assert.ok(output.includes('## Ranked Evidence Clusters'))
  assert.ok(output.includes('### 1. [Post Title](https://example.com/post)'))
  assert.ok(
    output.includes(
      'Hacker News · 2026-11-28 · 186 points, 122 comments (relevance 0.88, score 0.0322)',
    ),
  )
  assert.ok(output.includes('x'.repeat(400)))
  assert.ok(!output.includes('x'.repeat(401)))

  assert.ok(
    output.includes('### 2. [Identical Title](https://reddit.com/r/rust/1)'),
  )
  assert.ok(output.includes('reddit (relevance 0.50, score 0.0100)'))
  assert.ok(output.includes(EVIDENCE_CLOSE))
  assert.ok(output.includes(FOOTER_OPEN))
  assert.ok(output.includes(FOOTER_CLOSE))
})

test('renderCompact reports active sources as none when no source succeeded', () => {
  const output = renderCompact({
    candidates: [],
    results: [{ source: 'web', status: 'error', items: [], note: 'offline' }],
    topic: 'Empty run',
    syncedDate: '2026-11-29',
    fromDate: '2026-10-30',
    savedPath: '/tmp/empty.md',
  })

  assert.ok(output.includes('active sources: none'))
})
