import assert from 'node:assert/strict'
import test from 'node:test'

import { runScan } from '../../../../../.vowen/scripts/team-activity/lib/scan.mts'
import type {
  GhRunner,
  ScanState,
  TeamActivityConfig,
} from '../../../../../.vowen/scripts/team-activity/lib/types.mts'

function makeConfig(
  overrides: Partial<TeamActivityConfig> = {},
): TeamActivityConfig {
  return {
    authors: ['alice'],
    dupPairs: [],
    githubTeamSlug: undefined,
    includeIssues: false,
    labels: [],
    linear: undefined,
    name: 'core-team',
    org: 'acme',
    repos: ['acme/zebra', 'acme/alpha'],
    selfLogin: 'me',
    skipBots: true,
    slack: undefined,
    staleAfterDays: undefined,
    watchedComments: [],
    ...overrides,
  }
}

test('runScan orchestrates discovery, assessment, sorting, and follow-ups', () => {
  const cfg = makeConfig({
    dupPairs: [[5, 6]],
    watchedComments: [{ commentId: 700, pr: 2, repo: 'acme/alpha' }],
  })
  const state: ScanState = {
    reactions: { '700': 1 },
    scannedAt: '2026-01-01T00:00:00Z',
  }

  const gh: GhRunner = args => {
    if (args[0] === 'api' && args[3] === 'search/issues') {
      return [
        JSON.stringify({
          createdAt: '2026-01-02T00:00:00Z',
          draft: false,
          isPr: true,
          labels: [],
          login: 'alice',
          number: 20,
          repo: 'acme/zebra',
          title: 'Zebra PR',
          updatedAt: '2026-01-02T00:00:00Z',
          url: 'https://github.com/acme/zebra/pull/20',
        }),
        JSON.stringify({
          createdAt: '2026-01-02T00:00:00Z',
          draft: false,
          isPr: true,
          labels: [],
          login: 'alice',
          number: 10,
          repo: 'acme/alpha',
          title: 'Alpha PR 10',
          updatedAt: '2026-01-02T00:00:00Z',
          url: 'https://github.com/acme/alpha/pull/10',
        }),
        JSON.stringify({
          createdAt: '2026-01-02T00:00:00Z',
          draft: false,
          isPr: true,
          labels: [],
          login: 'alice',
          number: 2,
          repo: 'acme/alpha',
          title: 'Alpha PR 2',
          updatedAt: '2026-01-02T00:00:00Z',
          url: 'https://github.com/acme/alpha/pull/2',
        }),
      ].join('\n')
    }
    if (
      args[0] === 'pr' &&
      args[1] === 'view' &&
      args.includes('comments,reviews,reviewDecision')
    ) {
      return JSON.stringify({
        commenters: [],
        decision: 'REVIEW_REQUIRED',
        reviewers: [],
      })
    }
    if (
      args[0] === 'pr' &&
      args[1] === 'view' &&
      args.includes('author,comments,reviews')
    ) {
      return JSON.stringify({
        author: 'alice',
        comments: [
          {
            a: 'alice',
            at: '2026-01-02T01:00:00Z',
            body: 'Ready for another look',
          },
        ],
        reviews: [],
      })
    }
    if (
      args[0] === 'api' &&
      args[1] === 'repos/acme/alpha/issues/comments/700'
    ) {
      return '4\n'
    }
    if (args[0] === 'pr' && args[1] === 'view' && args.includes('state')) {
      return args[2] === '5' ? 'MERGED\n' : 'OPEN\n'
    }
    return undefined
  }

  const report = runScan(cfg, state, gh)

  assert.deepEqual(
    report.newItems.map(item => `${item.repo}#${item.number}`),
    ['acme/alpha#2', 'acme/alpha#10', 'acme/zebra#20'],
  )
  assert.deepEqual(report.closedDups, ['#5 is now MERGED'])
  assert.deepEqual(report.reactionChanges, [
    'comment 700 (PR 2): reactions 1 -> 4',
  ])
  assert.equal(report.replies.length, 1)
  assert.equal(report.replies[0]?.author, 'alice')
  assert.deepEqual(report.errors, [])
  assert.equal(state.reactions['700'], 4)
  assert.equal(state.scannedAt, '2026-01-01T00:00:00Z')
})

test('runScan combines errors from discovery, assessment, and follow-ups', () => {
  const cfg = makeConfig({
    authors: ['alice', 'bob'],
    dupPairs: [[9, 10]],
    repos: ['acme/app'],
    watchedComments: [{ commentId: 800, pr: 3 }],
  })
  const state: ScanState = {
    reactions: {},
    scannedAt: '2026-01-01T00:00:00Z',
  }

  const gh: GhRunner = args => {
    if (args[0] === 'api' && args[3] === 'search/issues') {
      const qArg = args.find(arg => arg.startsWith('q='))
      if (qArg?.includes('author:alice')) {
        return JSON.stringify({
          createdAt: '2026-01-02T00:00:00Z',
          draft: false,
          isPr: true,
          labels: [],
          login: 'alice',
          number: 1,
          repo: 'acme/app',
          title: 'PR 1',
          updatedAt: '2026-01-02T00:00:00Z',
          url: 'https://github.com/acme/app/pull/1',
        })
      }
      return undefined
    }
    return undefined
  }

  const report = runScan(cfg, state, gh)

  assert.equal(report.newItems.length, 1)
  assert.equal(
    report.newItems[0]?.reason,
    'open (review state could not be fetched — verify manually)',
  )
  assert.deepEqual(report.errors, [
    'search failed for query `repo:acme/app type:pr state:open author:bob` on page 1',
    'acme/app#1: review-state fetch failed',
    'pr acme/app#3: comment fetch failed',
    'comment 800: reaction fetch failed',
    'dup pair pr 9: state fetch failed',
    'dup pair pr 10: state fetch failed',
  ])
})
