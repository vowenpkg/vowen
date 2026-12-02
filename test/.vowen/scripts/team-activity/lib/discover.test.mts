import assert from 'node:assert/strict'
import test from 'node:test'

import { withDefaults } from '../../../../../.vowen/scripts/team-activity/lib/config.mts'
import {
  buildSearchQuery,
  discoverCandidates,
  planQueries,
  runSearch,
  searchCandidatesFromLines,
} from '../../../../../.vowen/scripts/team-activity/lib/discover.mts'
import type { GhRunner } from '../../../../../.vowen/scripts/team-activity/lib/types.mts'

test('buildSearchQuery uses repos when provided, otherwise org, plus optional author and label', () => {
  assert.equal(
    buildSearchQuery({
      kind: 'pr',
      org: 'acme',
      repos: [],
    }),
    'org:acme type:pr state:open',
  )

  assert.equal(
    buildSearchQuery({
      author: 'alice',
      kind: 'issue',
      label: 'needs triage',
      org: 'acme',
      repos: ['acme/web', 'acme/api'],
    }),
    'repo:acme/web repo:acme/api type:issue state:open author:alice label:"needs triage"',
  )
})

test('searchCandidatesFromLines parses valid lines, applies defaults, and drops invalid JSON', () => {
  const lines = [
    'not-json',
    JSON.stringify({
      createdAt: '2026-01-01T00:00:00Z',
      draft: true,
      isPr: true,
      labels: ['bug'],
      login: 'alice',
      number: 42,
      repo: 'acme/web',
      title: 'Fix bug',
      updatedAt: '2026-01-02T00:00:00Z',
      url: 'https://github.com/acme/web/pull/42',
    }),
    JSON.stringify({}),
  ]

  assert.deepEqual(searchCandidatesFromLines(lines), [
    {
      author: 'alice',
      createdAt: '2026-01-01T00:00:00Z',
      draft: true,
      kind: 'pr',
      labels: ['bug'],
      number: 42,
      repo: 'acme/web',
      title: 'Fix bug',
      updatedAt: '2026-01-02T00:00:00Z',
      url: 'https://github.com/acme/web/pull/42',
    },
    {
      author: '',
      createdAt: '',
      draft: false,
      kind: 'issue',
      labels: [],
      number: 0,
      repo: '',
      title: '',
      updatedAt: '',
      url: '',
    },
  ])
})

test('runSearch handles gh failure, pagination, and 1000-result truncation cap', () => {
  const failingGh: GhRunner = () => undefined
  assert.deepEqual(runSearch(failingGh, 'org:acme type:pr state:open'), {
    candidates: [],
    error: 'search failed for query `org:acme type:pr state:open` on page 1',
  })

  const makeLines = (count: number, offset: number): string =>
    Array.from({ length: count }, (_, idx) =>
      JSON.stringify({
        isPr: true,
        login: 'alice',
        number: offset + idx + 1,
        repo: 'acme/web',
        title: `PR ${offset + idx + 1}`,
        url: `https://github.com/acme/web/pull/${offset + idx + 1}`,
      }),
    ).join('\n')

  const calls: string[][] = []
  const paginatedGh: GhRunner = args => {
    calls.push(args)
    const pageArg = args.find(arg => arg.startsWith('page='))
    return pageArg === 'page=1' ? makeLines(100, 0) : makeLines(2, 100)
  }

  const paginated = runSearch(paginatedGh, 'org:acme type:pr state:open')
  assert.equal(paginated.error, undefined)
  assert.equal(paginated.candidates.length, 102)
  assert.equal(calls.length, 2)

  // Always returning 100 lines triggers the page >= 10 truncation cap.
  let capPages = 0
  const cappedGh: GhRunner = () => {
    capPages += 1
    return makeLines(100, capPages * 100)
  }
  const capped = runSearch(cappedGh, 'org:acme type:pr state:open')
  assert.equal(capPages, 10)
  assert.equal(capped.candidates.length, 1000)
  assert.match(capped.error ?? '', /hit the 1000-result search cap/)
})

test('planQueries fans out authors and labels across kinds and handles empty lists', () => {
  const scopeOnly = withDefaults({
    includeIssues: false,
    name: 'watch',
    org: 'acme',
    selfLogin: 'alice',
  })
  assert.deepEqual(planQueries(scopeOnly), ['org:acme type:pr state:open'])

  const fanned = withDefaults({
    authors: ['bob', 'alice'],
    includeIssues: true,
    labels: ['triage'],
    name: 'watch',
    org: 'acme',
    repos: ['acme/web'],
    selfLogin: 'alice',
  })
  assert.deepEqual(planQueries(fanned), [
    'repo:acme/web type:issue state:open author:alice',
    'repo:acme/web type:issue state:open author:bob',
    'repo:acme/web type:issue state:open label:"triage"',
    'repo:acme/web type:pr state:open author:alice',
    'repo:acme/web type:pr state:open author:bob',
    'repo:acme/web type:pr state:open label:"triage"',
  ])
})

test('discoverCandidates deduplicates by URL, drops empty URLs/bots/draft PRs, and collects errors', () => {
  const config = withDefaults({
    authors: ['alice', 'dependabot[bot]'],
    includeIssues: true,
    name: 'watch',
    org: 'acme',
    repos: ['acme/web'],
    selfLogin: 'alice',
    skipBots: true,
  })

  const prOpen = {
    createdAt: '2026-01-01T00:00:00Z',
    draft: false,
    isPr: true,
    labels: [],
    login: 'alice',
    number: 1,
    repo: 'acme/web',
    title: 'Open PR',
    updatedAt: '2026-01-01T00:00:00Z',
    url: 'https://github.com/acme/web/pull/1',
  }
  const prDraft = {
    ...prOpen,
    draft: true,
    number: 2,
    title: 'Draft PR',
    url: 'https://github.com/acme/web/pull/2',
  }
  const issueDraftFlag = {
    ...prOpen,
    draft: true,
    isPr: false,
    number: 3,
    title: 'Issue',
    url: 'https://github.com/acme/web/issues/3',
  }
  const botPr = {
    ...prOpen,
    login: 'dependabot[bot]',
    number: 4,
    url: 'https://github.com/acme/web/pull/4',
  }
  const emptyUrl = {
    ...prOpen,
    number: 5,
    url: '',
  }

  const gh: GhRunner = args => {
    const q = args.find(arg => arg.startsWith('q=')) ?? ''
    if (q.includes('type:issue') && q.includes('author:dependabot[bot]')) {
      return undefined
    }
    if (q.includes('type:pr') && q.includes('author:alice')) {
      return [
        JSON.stringify(prOpen),
        JSON.stringify(prOpen),
        JSON.stringify(prDraft),
        JSON.stringify(emptyUrl),
      ].join('\n')
    }
    if (q.includes('type:issue') && q.includes('author:alice')) {
      return JSON.stringify(issueDraftFlag)
    }
    return JSON.stringify(botPr)
  }

  const result = discoverCandidates(config, gh)
  assert.equal(result.errors.length, 1)
  assert.match(result.errors[0] ?? '', /search failed for query/)
  assert.deepEqual(
    result.candidates.map(c => c.url),
    [
      'https://github.com/acme/web/issues/3',
      'https://github.com/acme/web/pull/1',
    ],
  )

  // When skipBots is false, bot authors are retained.
  const keepBotsConfig = withDefaults({
    authors: ['dependabot[bot]'],
    includeIssues: false,
    name: 'watch',
    org: 'acme',
    repos: ['acme/web'],
    selfLogin: 'alice',
    skipBots: false,
  })
  const kept = discoverCandidates(keepBotsConfig, () => JSON.stringify(botPr))
  assert.equal(kept.errors.length, 0)
  assert.deepEqual(
    kept.candidates.map(c => c.author),
    ['dependabot[bot]'],
  )
})
