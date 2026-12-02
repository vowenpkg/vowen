import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { FetchContext } from '../../../../../../.vowen/scripts/researching-recency/lib/types.mts'

const GITHUB_URL = new URL(
  '../../../../../../.vowen/scripts/researching-recency/lib/sources/github.mts',
  import.meta.url,
).href

interface FetchGitHubCall {
  options: {
    headers?: Record<string, string> | undefined
    timeout?: number | undefined
    token?: string | undefined
  }
  url: string
}

interface MockState {
  fetchCalls: FetchGitHubCall[]
  fetchImpl: (
    url: string,
    options: FetchGitHubCall['options'],
  ) => Promise<unknown>
  resolveGhTokenCalls: number
  resolveGhTokenImpl: () => Promise<{ token: string } | undefined>
}

const MOCK_KEY = Symbol.for('vowen.test.researchingRecency.githubMockState')
const mockState: MockState = {
  fetchCalls: [],
  fetchImpl: async () => ({ items: [] }),
  resolveGhTokenCalls: 0,
  resolveGhTokenImpl: async () => undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:github-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.researchingRecency.githubMockState')]
          export async function fetchGitHub(url, options) {
            state.fetchCalls.push({ url, options })
            return await state.fetchImpl(url, options)
          }
        `,
      }
    }
    if (url === 'mock:gh-token-library') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.researchingRecency.githubMockState')]
          export async function resolveGhToken() {
            state.resolveGhTokenCalls += 1
            return await state.resolveGhTokenImpl()
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === GITHUB_URL) {
      if (specifier === './github-request.mts') {
        return { shortCircuit: true, url: 'mock:github-request' }
      }
      if (specifier === '../../../auth/gh/token-library.mts') {
        return { shortCircuit: true, url: 'mock:gh-token-library' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { buildSearchUrl, githubAdapter, resolveToken, toSourceItem } =
  await import('../../../../../../.vowen/scripts/researching-recency/lib/sources/github.mts')

test.after(() => {
  hooks.deregister()
})

function resetMocks(): void {
  mockState.fetchCalls.length = 0
  mockState.fetchImpl = async () => ({ items: [] })
  mockState.resolveGhTokenCalls = 0
  mockState.resolveGhTokenImpl = async () => undefined
}

function stubEnv(
  t: test.TestContext,
  overrides: Record<string, string | undefined>,
): void {
  const previous = new Map<
    string,
    { hadOwn: boolean; value: string | undefined }
  >()
  for (const key of Object.keys(overrides)) {
    previous.set(key, {
      hadOwn: Object.hasOwn(process.env, key),
      value: process.env[key],
    })
    const value = overrides[key]
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  t.after(() => {
    for (const [key, entry] of previous) {
      if (entry.hadOwn && entry.value !== undefined) {
        process.env[key] = entry.value
      } else {
        delete process.env[key]
      }
    }
  })
}

const CONTEXT: FetchContext = {
  days: 7,
  now: Date.parse('2026-06-15T12:00:00.000Z'),
  perStream: 25,
}

test('resolveToken prefers GITHUB_TOKEN, then GH_TOKEN, then resolveGhToken', async t => {
  resetMocks()
  stubEnv(t, { GITHUB_TOKEN: 'env-github', GH_TOKEN: 'env-gh' })
  assert.equal(await resolveToken(), 'env-github')
  assert.equal(mockState.resolveGhTokenCalls, 0)

  stubEnv(t, { GITHUB_TOKEN: undefined, GH_TOKEN: 'env-gh' })
  assert.equal(await resolveToken(), 'env-gh')
  assert.equal(mockState.resolveGhTokenCalls, 0)

  stubEnv(t, { GITHUB_TOKEN: undefined, GH_TOKEN: undefined })
  mockState.resolveGhTokenImpl = async () => ({ token: 'cached-token' })
  assert.equal(await resolveToken(), 'cached-token')
  assert.equal(mockState.resolveGhTokenCalls, 1)

  mockState.resolveGhTokenImpl = async () => undefined
  assert.equal(await resolveToken(), undefined)
  assert.equal(mockState.resolveGhTokenCalls, 2)
})

test('buildSearchUrl formats query, window date, sort, order, and per_page', () => {
  const url = new URL(buildSearchUrl('node test runner', CONTEXT))
  assert.equal(
    url.origin + url.pathname,
    'https://api.github.com/search/issues',
  )
  assert.equal(
    url.searchParams.get('q'),
    'node test runner created:>=2026-06-08',
  )
  assert.equal(url.searchParams.get('sort'), 'reactions')
  assert.equal(url.searchParams.get('order'), 'desc')
  assert.equal(url.searchParams.get('per_page'), '25')
})

test('toSourceItem maps issues, PRs, and missing optional fields', () => {
  const prItem = toSourceItem({
    body: 'PR body',
    comments: 4,
    created_at: '2026-06-10T00:00:00Z',
    html_url: 'https://github.com/org/repo/pull/42',
    number: 42,
    pull_request: { url: 'https://api.github.com/...' },
    reactions: { total_count: 9 },
    state: 'closed',
    title: 'Fix bug',
    user: { login: 'octocat' },
  })
  assert.deepEqual(prItem, {
    author: 'octocat',
    body: 'PR body',
    container: 'GitHub PR',
    engagement: { comments: 4, reactions: 9 },
    itemId: '42',
    metadata: { isPullRequest: true, state: 'closed' },
    publishedAt: '2026-06-10T00:00:00Z',
    snippet: 'Fix bug',
    source: 'github',
    title: 'Fix bug',
    url: 'https://github.com/org/repo/pull/42',
  })

  const minimalIssue = toSourceItem({
    created_at: '',
    user: { login: '' },
  })
  assert.deepEqual(minimalIssue, {
    author: undefined,
    body: '',
    container: 'GitHub issue',
    engagement: { comments: 0, reactions: 0 },
    itemId: '',
    metadata: { isPullRequest: false, state: 'open' },
    publishedAt: undefined,
    snippet: '',
    source: 'github',
    title: '',
    url: '',
  })
})

test('githubAdapter metadata and fetch authenticated/unauthenticated/malformed/error cases', async t => {
  assert.equal(githubAdapter.source, 'github')
  assert.equal(githubAdapter.isAvailable(), true)

  // Authenticated request.
  resetMocks()
  stubEnv(t, { GITHUB_TOKEN: 'tok-123', GH_TOKEN: undefined })
  mockState.fetchImpl = async () => ({
    items: [
      {
        html_url: 'https://github.com/a/b/issues/1',
        number: 1,
        title: 'First',
      },
    ],
  })
  const authResult = await githubAdapter.fetch('vowen', CONTEXT)
  assert.equal(authResult.source, 'github')
  assert.equal(authResult.status, 'ok')
  assert.equal(authResult.note, undefined)
  assert.equal(authResult.items.length, 1)
  assert.equal(authResult.items[0]!.itemId, '1')
  assert.equal(
    mockState.fetchCalls[0]!.options.headers?.['Authorization'],
    'Bearer tok-123',
  )
  assert.equal(mockState.fetchCalls[0]!.options.timeout, 30_000)

  // Unauthenticated request with object lacking items.
  resetMocks()
  stubEnv(t, { GITHUB_TOKEN: undefined, GH_TOKEN: undefined })
  mockState.fetchImpl = async () => ({})
  const unauthEmpty = await githubAdapter.fetch('vowen', CONTEXT)
  assert.equal(unauthEmpty.status, 'ok')
  assert.equal(unauthEmpty.note, 'unauthenticated (lower rate limit)')
  assert.deepEqual(unauthEmpty.items, [])
  assert.equal(
    mockState.fetchCalls[0]!.options.headers?.['Authorization'],
    undefined,
  )

  // Non-object response.
  resetMocks()
  stubEnv(t, { GITHUB_TOKEN: undefined, GH_TOKEN: undefined })
  mockState.fetchImpl = async () => null
  const nonObj = await githubAdapter.fetch('vowen', CONTEXT)
  assert.equal(nonObj.status, 'ok')
  assert.deepEqual(nonObj.items, [])

  // Error path.
  resetMocks()
  stubEnv(t, { GITHUB_TOKEN: undefined, GH_TOKEN: undefined })
  mockState.fetchImpl = async () => {
    throw new Error('rate limited')
  }
  const errResult = await githubAdapter.fetch('vowen', CONTEXT)
  assert.deepEqual(errResult, {
    items: [],
    note: 'rate limited',
    source: 'github',
    status: 'error',
  })
})
