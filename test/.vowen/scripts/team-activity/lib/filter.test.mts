import assert from 'node:assert/strict'
import test from 'node:test'

import { withDefaults } from '../../../../../.vowen/scripts/team-activity/lib/config.mts'
import type { RawCandidate } from '../../../../../.vowen/scripts/team-activity/lib/discover.mts'
import { assessItems } from '../../../../../.vowen/scripts/team-activity/lib/filter.mts'
import type { GhRunner } from '../../../../../.vowen/scripts/team-activity/lib/types.mts'

function makeCandidate(overrides: Partial<RawCandidate> = {}): RawCandidate {
  return {
    author: 'bob',
    createdAt: '2026-01-01T00:00:00Z',
    draft: false,
    kind: 'pr',
    labels: ['triage'],
    number: 10,
    repo: 'acme/web',
    title: 'Add feature',
    updatedAt: '2026-01-02T00:00:00Z',
    url: 'https://github.com/acme/web/pull/10',
    ...overrides,
  }
}

test('assessItems skips draft PRs and already-engaged items while surfacing unengaged PRs and issues', () => {
  const config = withDefaults({
    name: 'watch',
    org: 'acme',
    selfLogin: 'alice',
    skipBots: true,
  })

  const draftPr = makeCandidate({ draft: true, number: 1 })
  const selfCommentedPr = makeCandidate({ number: 2 })
  const humanReviewedPr = makeCandidate({ number: 3 })
  const botOnlyPr = makeCandidate({
    number: 4,
    url: 'https://github.com/acme/web/pull/4',
  })
  const reviewRequiredPr = makeCandidate({
    number: 5,
    url: 'https://github.com/acme/web/pull/5',
  })
  const openIssue = makeCandidate({
    kind: 'issue',
    number: 6,
    url: 'https://github.com/acme/web/issues/6',
  })

  const ghCalls: string[][] = []
  const gh: GhRunner = args => {
    ghCalls.push(args)
    const target = args[2]
    if (target === '2') {
      return JSON.stringify({
        commenters: ['alice'],
        decision: '',
        reviewers: [],
      })
    }
    if (target === '3') {
      return JSON.stringify({
        commenters: [],
        decision: 'COMMENTED',
        reviewers: ['carol'],
      })
    }
    if (target === '4') {
      return JSON.stringify({
        commenters: ['coderabbitai[bot]'],
        reviewers: ['cursor[bot]'],
      })
    }
    if (target === '5') {
      return JSON.stringify({
        commenters: [],
        decision: 'REVIEW_REQUIRED',
        reviewers: [],
      })
    }
    if (target === '6') {
      return JSON.stringify({})
    }
    return undefined
  }

  const result = assessItems(
    [
      draftPr,
      selfCommentedPr,
      humanReviewedPr,
      botOnlyPr,
      reviewRequiredPr,
      openIssue,
    ],
    gh,
    config,
  )

  assert.equal(result.errors.length, 0)
  // Draft PR #1 never triggers a gh view call.
  assert.equal(ghCalls.length, 5)
  assert.equal(ghCalls[4]?.[0], 'issue')

  assert.deepEqual(
    result.items.map(i => ({ number: i.number, reason: i.reason })),
    [
      { number: 4, reason: 'open, no human review yet' },
      {
        number: 5,
        reason: 'open, review required, no human has looked yet',
      },
      { number: 6, reason: 'open, no response yet' },
    ],
  )
})

test('assessItems treats bot engagement as human when skipBots is false', () => {
  const config = withDefaults({
    name: 'watch',
    org: 'acme',
    selfLogin: 'alice',
    skipBots: false,
  })
  const botCommentedPr = makeCandidate({ number: 7 })
  const gh: GhRunner = () =>
    JSON.stringify({
      commenters: ['coderabbitai[bot]'],
      decision: '',
      reviewers: [],
    })

  const result = assessItems([botCommentedPr], gh, config)
  assert.equal(result.errors.length, 0)
  assert.equal(result.items.length, 0)
})

test('assessItems surfaces items with loud errors when gh view fails or returns invalid JSON', () => {
  const config = withDefaults({
    name: 'watch',
    org: 'acme',
    selfLogin: 'alice',
  })

  const failedFetchPr = makeCandidate({
    number: 20,
    url: 'https://github.com/acme/web/pull/20',
  })
  const badJsonIssue = makeCandidate({
    kind: 'issue',
    number: 21,
    url: 'https://github.com/acme/web/issues/21',
  })

  const gh: GhRunner = args => {
    if (args[0] === 'pr') {
      return undefined
    }
    return '{bad-json'
  }

  const result = assessItems([failedFetchPr, badJsonIssue], gh, config)
  assert.deepEqual(result.errors, [
    'acme/web#20: review-state fetch failed',
    'acme/web#21: review-state fetch failed',
  ])
  assert.deepEqual(
    result.items.map(i => ({ number: i.number, reason: i.reason })),
    [
      {
        number: 20,
        reason: 'open (review state could not be fetched — verify manually)',
      },
      {
        number: 21,
        reason: 'open (review state could not be fetched — verify manually)',
      },
    ],
  )
})
