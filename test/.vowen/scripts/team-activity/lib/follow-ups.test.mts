import assert from 'node:assert/strict'
import test from 'node:test'

import { withDefaults } from '../../../../../.vowen/scripts/team-activity/lib/config.mts'
import {
  attributeQuote,
  scanFollowUps,
} from '../../../../../.vowen/scripts/team-activity/lib/follow-ups.mts'
import type {
  GhRunner,
  ScanState,
} from '../../../../../.vowen/scripts/team-activity/lib/types.mts'

test('attributeQuote matches quoted comment or review by another author when needle >= 12 chars', () => {
  const comments = [
    { a: 'alice', body: 'Please extract this helper into a shared module.' },
    { a: 'bob', body: 'My own earlier note that is long enough to match.' },
  ]
  const reviews = [
    { a: 'carol', body: 'Looks good overall, check edge case on empty input.' },
    { a: 'bob', body: 'Self review body long enough to match.' },
  ]

  // No quote line
  assert.equal(
    attributeQuote({ a: 'bob', body: 'Thanks!' }, comments, reviews),
    undefined,
  )

  // Short quote (< 12 chars)
  assert.equal(
    attributeQuote({ a: 'bob', body: '> too short\nOk' }, comments, reviews),
    undefined,
  )

  // Matches another author's comment
  assert.equal(
    attributeQuote(
      { a: 'bob', body: '> Please extract this helper\nDone!' },
      comments,
      reviews,
    ),
    "alice's comment",
  )

  // Skips self comment even when body matches
  assert.equal(
    attributeQuote(
      {
        a: 'bob',
        body: '> My own earlier note that is long enough to match.\nFollow up',
      },
      comments,
      reviews,
    ),
    undefined,
  )

  // Matches another author's review (and skips self review)
  assert.equal(
    attributeQuote(
      { a: 'bob', body: '> check edge case on empty input\nFixed.' },
      comments,
      reviews,
    ),
    "carol's review",
  )
  assert.equal(
    attributeQuote(
      { a: 'bob', body: '> Self review body long enough to match.\nFixed.' },
      comments,
      reviews,
    ),
    undefined,
  )

  // Unmatched long quote returns undefined
  assert.equal(
    attributeQuote(
      { a: 'bob', body: '> something nobody actually wrote anywhere\nOkay' },
      comments,
      reviews,
    ),
    undefined,
  )
})

test('scanFollowUps scans replies, reaction deltas, dup pairs, and collects errors', () => {
  const config = withDefaults({
    authors: ['teammate'],
    dupPairs: [
      [10, 11],
      [12, 13],
    ],
    name: 'watch',
    org: 'acme',
    repos: ['acme/web'],
    selfLogin: 'alice',
    watchedComments: [
      { commentId: 101, pr: 50 },
      // Same repo#pr so reply fetch is deduplicated, reaction fetch still runs.
      { commentId: 102, pr: 50, repo: 'acme/web' },
      { commentId: 103, pr: 51, repo: 'acme/api' },
      { commentId: 104, pr: 52, repo: 'acme/api' },
    ],
  })

  const state: ScanState = {
    reactions: { '101': 2, '102': 1 },
    scannedAt: '2026-01-01T00:00:00Z',
  }

  const longBody = 'x'.repeat(450)
  let replyFetchCountForPr50 = 0
  const replyPayloads: Record<string, string | undefined> = {
    '50': JSON.stringify({
      author: 'pr-owner',
      comments: [
        // Before `since` -> ignored
        { a: 'pr-owner', at: '2025-12-31T23:59:59Z', body: 'old' },
        // Self -> ignored
        {
          a: 'alice',
          at: '2026-01-02T00:00:00Z',
          body: 'Please rename this function.',
        },
        // Bot -> ignored
        { a: 'dependabot[bot]', at: '2026-01-02T00:01:00Z', body: 'bot' },
        // PR author reply quoting alice
        {
          a: 'pr-owner',
          at: '2026-01-02T00:02:00Z',
          body: '> Please rename this function.\nDone!',
        },
        // Teammate reply
        { a: 'teammate', at: '2026-01-02T00:03:00Z', body: longBody },
        // Outside contributor reply
        { a: 'outsider', at: '2026-01-02T00:04:00Z', body: 'Hello' },
      ],
      reviews: [],
    }),
    '52': '{invalid-json',
  }
  const prStates: Record<string, string | undefined> = {
    '10': 'OPEN\n',
    '11': 'MERGED\n',
    '13': 'CLOSED\n',
  }
  const reactionTotals: Record<string, string | undefined> = {
    '101': '5\n',
    '102': '1\n',
    '104': 'not-a-number\n',
  }

  const gh: GhRunner = args => {
    if (args[0] === 'pr' && args[1] === 'view') {
      const pr = args[2] ?? ''
      const jsonField = args[args.indexOf('--json') + 1]
      if (jsonField === 'author,comments,reviews') {
        if (pr === '50') {
          replyFetchCountForPr50 += 1
        }
        return replyPayloads[pr]
      }
      if (jsonField === 'state') {
        return prStates[pr]
      }
    }
    if (args[0] === 'api') {
      const commentId = args[1]?.split('/').pop() ?? ''
      return reactionTotals[commentId]
    }
    return undefined
  }

  const result = scanFollowUps(config, state, gh)

  assert.equal(replyFetchCountForPr50, 1)
  assert.deepEqual(result.replies, [
    {
      author: 'pr-owner',
      body: '> Please rename this function.\nDone!',
      createdAt: '2026-01-02T00:02:00Z',
      pr: 50,
      quotedFrom: "alice's comment",
      repo: 'acme/web',
      role: 'pr-author',
    },
    {
      author: 'teammate',
      body: 'x'.repeat(400),
      createdAt: '2026-01-02T00:03:00Z',
      pr: 50,
      quotedFrom: undefined,
      repo: 'acme/web',
      role: 'team',
    },
    {
      author: 'outsider',
      body: 'Hello',
      createdAt: '2026-01-02T00:04:00Z',
      pr: 50,
      quotedFrom: undefined,
      repo: 'acme/web',
      role: 'other',
    },
  ])
  assert.deepEqual(result.reactionChanges, [
    'comment 101 (PR 50): reactions 2 -> 5',
  ])
  assert.equal(state.reactions['101'], 5)
  assert.deepEqual(result.closedDups, [
    '#11 is now MERGED',
    '#13 is now CLOSED',
  ])
  assert.deepEqual(result.errors, [
    'pr acme/api#51: comment fetch failed',
    'pr acme/api#52: unparseable comment payload',
    'comment 103: reaction fetch failed',
    'dup pair pr 12: state fetch failed',
  ])
})

test('scanFollowUps falls back to org/org repo when config.repos is empty and initializes reaction counts from 0', () => {
  const config = withDefaults({
    dupPairs: [[77, 78]],
    name: 'watch',
    org: 'acme',
    repos: [],
    selfLogin: 'alice',
    watchedComments: [{ commentId: 555, pr: 9 }],
  })
  const state: ScanState = {
    reactions: {},
    scannedAt: '2026-01-01T00:00:00Z',
  }
  const seenRepos: string[] = []
  const gh: GhRunner = args => {
    const repoIdx = args.indexOf('--repo')
    if (repoIdx !== -1) {
      seenRepos.push(args[repoIdx + 1] ?? '')
    }
    if (args[0] === 'api') {
      seenRepos.push(args[1] ?? '')
      return '3'
    }
    if (args[args.indexOf('--json') + 1] === 'state') {
      return 'OPEN'
    }
    return JSON.stringify({ author: 'bob', comments: [], reviews: [] })
  }

  const result = scanFollowUps(config, state, gh)
  assert.deepEqual(seenRepos, [
    'acme/acme',
    'repos/acme/acme/issues/comments/555',
    'acme/acme',
    'acme/acme',
  ])
  assert.deepEqual(result.reactionChanges, [
    'comment 555 (PR 9): reactions 0 -> 3',
  ])
  assert.equal(state.reactions['555'], 3)
  assert.deepEqual(result.errors, [])
})
