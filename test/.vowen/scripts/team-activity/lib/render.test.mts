import assert from 'node:assert/strict'
import test from 'node:test'

import {
  renderReport,
  scanChanged,
} from '../../../../../.vowen/scripts/team-activity/lib/render.mts'
import type {
  ActivityItem,
  CommentActivity,
  ScanReport,
  TeamActivityConfig,
} from '../../../../../.vowen/scripts/team-activity/lib/types.mts'

function makeConfig(
  overrides: Partial<TeamActivityConfig> = {},
): TeamActivityConfig {
  return {
    authors: ['alice', 'bob'],
    dupPairs: [],
    githubTeamSlug: undefined,
    includeIssues: false,
    labels: [],
    linear: undefined,
    name: 'core-team',
    org: 'acme',
    repos: ['acme/app'],
    selfLogin: 'me',
    skipBots: true,
    slack: undefined,
    staleAfterDays: undefined,
    watchedComments: [],
    ...overrides,
  }
}

function makeReport(overrides: Partial<ScanReport> = {}): ScanReport {
  return {
    closedDups: [],
    errors: [],
    newItems: [],
    reactionChanges: [],
    replies: [],
    ...overrides,
  }
}

function makeItem(overrides: Partial<ActivityItem> = {}): ActivityItem {
  return {
    author: 'alice',
    createdAt: '2026-01-01T00:00:00Z',
    kind: 'pr',
    labels: ['bug'],
    number: 42,
    reason: 'open, no human review yet',
    repo: 'acme/app',
    title: 'Fix widget',
    updatedAt: '2026-01-02T00:00:00Z',
    url: 'https://github.com/acme/app/pull/42',
    ...overrides,
  }
}

function makeReply(overrides: Partial<CommentActivity> = {}): CommentActivity {
  return {
    author: 'alice',
    body: 'Thanks for the review!',
    createdAt: '2026-01-02T12:00:00Z',
    pr: 10,
    quotedFrom: undefined,
    repo: 'acme/app',
    role: 'pr-author',
    ...overrides,
  }
}

test('scanChanged returns false when all report arrays are empty', () => {
  assert.equal(scanChanged(makeReport()), false)
})

test('scanChanged returns true when any signal array is non-empty', () => {
  assert.equal(
    scanChanged(makeReport({ closedDups: ['#1 is now CLOSED'] })),
    true,
  )
  assert.equal(scanChanged(makeReport({ errors: ['boom'] })), true)
  assert.equal(scanChanged(makeReport({ newItems: [makeItem()] })), true)
  assert.equal(
    scanChanged(
      makeReport({ reactionChanges: ['comment 1: reactions 0 -> 1'] }),
    ),
    true,
  )
  assert.equal(scanChanged(makeReport({ replies: [makeReply()] })), true)
})

test('renderReport returns quiet summary without dup pairs', () => {
  const cfg = makeConfig({
    watchedComments: [
      { commentId: 1, pr: 10 },
      { commentId: 2, pr: 11 },
    ],
  })
  const output = renderReport(cfg, makeReport())
  assert.equal(
    output,
    'SCAN: all quiet — heartbeat green, core-team: no open items need review, nothing new on the 2 watched comments, board unchanged.',
  )
})

test('renderReport includes dup pairs phrase in quiet summary when configured', () => {
  const cfg = makeConfig({
    dupPairs: [
      [101, 102],
      [201, 202],
    ],
  })
  const output = renderReport(cfg, makeReport())
  assert.equal(
    output,
    'SCAN: all quiet — heartbeat green, core-team: no open items need review, nothing new on the 0 watched comments, dup pair #101/#102, #201/#202 still open, board unchanged.',
  )
})

test('renderReport formats all change sections and reply quote cautions', () => {
  const cfg = makeConfig({ selfLogin: 'me' })
  const report = makeReport({
    closedDups: ['#101 is now MERGED'],
    errors: ['acme/app#99: review-state fetch failed'],
    newItems: [
      makeItem({
        kind: 'issue',
        number: 7,
        reason: 'open, no response yet',
        repo: 'acme/lib',
        title: 'Crash on boot',
        url: 'https://github.com/acme/lib/issues/7',
      }),
    ],
    reactionChanges: ['comment 55 (PR 10): reactions 0 -> 2'],
    replies: [
      makeReply({
        author: 'alice',
        body: 'Updated!',
        createdAt: '2026-01-03T00:00:00Z',
        pr: 10,
        quotedFrom: undefined,
        role: 'pr-author',
      }),
      makeReply({
        author: 'bob',
        body: 'Good point',
        createdAt: '2026-01-03T01:00:00Z',
        pr: 11,
        quotedFrom: "me's comment",
        role: 'team',
      }),
      makeReply({
        author: 'carol',
        body: 'Agreed with Bob',
        createdAt: '2026-01-03T02:00:00Z',
        pr: 12,
        quotedFrom: "bob's review",
        role: 'other',
      }),
    ],
  })

  const output = renderReport(cfg, report)
  assert.deepEqual(output.split('\n'), [
    'SCAN: CHANGES',
    '- needs review: acme/lib#7 (issue) Crash on boot — open, no response yet https://github.com/acme/lib/issues/7',
    '- reply on PR acme/app#10 by alice (PR author) at 2026-01-03T00:00:00Z: Updated!',
    "- reply on PR acme/app#11 by bob (team, quotes me's comment) at 2026-01-03T01:00:00Z: Good point",
    "- reply on PR acme/app#12 by carol (other, quotes bob's review) [NOT a reply to me — engage only if it addresses me directly] at 2026-01-03T02:00:00Z: Agreed with Bob",
    '- comment 55 (PR 10): reactions 0 -> 2',
    '- dup pair movement: #101 is now MERGED',
    '- scan error: acme/app#99: review-state fetch failed',
  ])
})
