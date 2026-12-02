import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  ActivityItem,
  CommentActivity,
  CommentAuthorRole,
  GhRunner,
  ItemKind,
  LinearConfig,
  ScanReport,
  ScanState,
  SlackConfig,
  TeamActivityConfig,
  WatchedComment,
} from '../../../../../.vowen/scripts/team-activity/lib/types.mts'

test('team-activity type contracts accept valid shapes', () => {
  const kind: ItemKind = 'pr'
  const role: CommentAuthorRole = 'team'
  const watched: WatchedComment = { commentId: 1, pr: 2, repo: 'acme/app' }
  const linear: LinearConfig = {
    deriveRoster: true,
    enrich: false,
    linearToGithub: { alice: 'alice-gh' },
    team: 'ENG',
  }
  const slack: SlackConfig = {
    channel: 'C123',
    notifyStyle: 'reply',
    read: true,
  }
  const config: TeamActivityConfig = {
    authors: ['alice'],
    dupPairs: [[1, 2]],
    githubTeamSlug: 'core',
    includeIssues: true,
    labels: ['triage'],
    linear,
    name: 'core',
    org: 'acme',
    repos: ['acme/app'],
    selfLogin: 'me',
    skipBots: true,
    slack,
    staleAfterDays: 14,
    watchedComments: [watched],
  }
  const item: ActivityItem = {
    author: 'alice',
    createdAt: '2026-01-01T00:00:00Z',
    kind,
    labels: ['triage'],
    number: 2,
    reason: 'open, no human review yet',
    repo: 'acme/app',
    title: 'Add feature',
    updatedAt: '2026-01-01T00:00:00Z',
    url: 'https://github.com/acme/app/pull/2',
  }
  const reply: CommentActivity = {
    author: 'bob',
    body: 'Looks good',
    createdAt: '2026-01-02T00:00:00Z',
    pr: 2,
    quotedFrom: "me's comment",
    repo: 'acme/app',
    role,
  }
  const state: ScanState = {
    reactions: { '1': 2 },
    scannedAt: '2026-01-02T00:00:00Z',
  }
  const report: ScanReport = {
    closedDups: [],
    errors: [],
    newItems: [item],
    reactionChanges: [],
    replies: [reply],
  }
  const gh: GhRunner = args => args.join(' ')

  assert.equal(config.name, 'core')
  assert.equal(state.reactions['1'], 2)
  assert.equal(report.newItems[0]?.kind, 'pr')
  assert.equal(gh(['pr', 'view']), 'pr view')
})
