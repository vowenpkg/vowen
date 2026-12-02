import assert from 'node:assert/strict'
import test from 'node:test'

import type { GhApiResponse } from '../../../../../../.vowen/scripts/github/admin/push/github.mts'
import {
  readAdminPushEnterpriseExemptions,
  readAdminPushRulesetList,
  verifyAdminPushProtection,
} from '../../../../../../.vowen/scripts/github/admin/push/protection.mts'

const AUDIT_EXEMPTION_NAME =
  'Audit GHA Workflows - add disable-github-actions-security to disable'
const REVIEW_EXEMPTION_NAME =
  'Require PRs + reviews + audit GHA workflows - add doesnt-touch-customers to disable'

const REPO_CONFIG = {
  host: 'github.com',
  owner: 'example-org',
  repo: 'example-repo',
  branch: 'main',
}

function makeResponse(
  body: unknown,
  headers: Record<string, string> = {},
): GhApiResponse {
  return {
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers,
    status: 200,
  }
}

function makeCanonicalRulesetDetail(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 42,
    name: 'vowen-main-protection',
    target: 'branch',
    enforcement: 'active',
    conditions: {
      ref_name: {
        include: ['~DEFAULT_BRANCH'],
        exclude: [],
      },
    },
    rules: [
      {
        type: 'pull_request',
        parameters: {
          required_approving_review_count: 1,
          dismiss_stale_reviews_on_push: false,
          require_last_push_approval: false,
          require_code_owner_review: false,
          required_review_thread_resolution: true,
        },
      },
    ],
    bypass_actors: [
      {
        actor_id: 5,
        actor_type: 'RepositoryRole',
        bypass_mode: 'always',
      },
    ],
    ...overrides,
  }
}

test('readAdminPushEnterpriseExemptions detects active enterprise branch exemption rulesets', () => {
  assert.deepEqual(readAdminPushEnterpriseExemptions(makeResponse([])), {
    audit: false,
    review: false,
  })

  const nonPaginated = readAdminPushEnterpriseExemptions(
    makeResponse(
      [
        {
          name: AUDIT_EXEMPTION_NAME,
          target: 'branch',
          enforcement: 'active',
          source_type: 'Enterprise',
        },
        {
          name: REVIEW_EXEMPTION_NAME,
          target: 'branch',
          enforcement: 'disabled',
          source_type: 'Enterprise',
        },
        {
          name: REVIEW_EXEMPTION_NAME,
          target: 'tag',
          enforcement: 'active',
          source_type: 'Enterprise',
        },
        {
          name: REVIEW_EXEMPTION_NAME,
          target: 'branch',
          enforcement: 'active',
          source_type: 'Organization',
        },
        {
          name: 'Unrelated Enterprise Rule',
          target: 'branch',
          enforcement: 'active',
          source_type: 'Enterprise',
        },
      ],
      { link: '<https://api.github.com/next>; rel="prev"' },
    ),
  )
  assert.deepEqual(nonPaginated, { audit: true, review: false })

  const both = readAdminPushEnterpriseExemptions(
    makeResponse([
      {
        name: AUDIT_EXEMPTION_NAME,
        target: 'branch',
        enforcement: 'active',
        source_type: 'Enterprise',
      },
      {
        name: REVIEW_EXEMPTION_NAME,
        target: 'branch',
        enforcement: 'evaluate',
        source_type: 'Repository',
      },
      {
        name: REVIEW_EXEMPTION_NAME,
        target: 'branch',
        enforcement: 'active',
        source_type: 'Enterprise',
      },
    ]),
  )
  assert.deepEqual(both, { audit: true, review: true })
})

test('readAdminPushEnterpriseExemptions rejects incomplete, paginated, or malformed ruleset evidence', () => {
  assert.throws(
    () => readAdminPushEnterpriseExemptions(makeResponse({ items: [] })),
    /Incomplete ruleset evidence/,
  )

  const hundred = Array.from({ length: 100 }, (_v, idx) => ({
    name: `rule-${idx}`,
    target: 'branch',
    enforcement: 'active',
    source_type: 'Enterprise',
  }))
  assert.throws(
    () => readAdminPushEnterpriseExemptions(makeResponse(hundred)),
    /Incomplete ruleset evidence/,
  )

  assert.throws(
    () =>
      readAdminPushEnterpriseExemptions(
        makeResponse([], {
          link: '<https://api.github.com/next>; rel="next"',
        }),
      ),
    /Incomplete ruleset evidence/,
  )

  const malformedEntries: unknown[] = [
    null,
    'not-an-object',
    { target: 'branch', enforcement: 'active', source_type: 'Enterprise' },
    {
      name: 'x',
      target: 'branch',
      enforcement: 'unknown',
      source_type: 'Enterprise',
    },
    {
      name: 'x',
      target: 'branch',
      enforcement: 'active',
      source_type: 'Team',
    },
  ]
  for (const entry of malformedEntries) {
    assert.throws(
      () => readAdminPushEnterpriseExemptions(makeResponse([entry])),
      /Invalid ruleset evidence/,
    )
  }
})

test('readAdminPushRulesetList queries repository rulesets with parent inclusion', async () => {
  const calls: Array<{
    args: readonly string[]
    options: unknown
  }> = []
  const expected = makeResponse([])
  const githubOpts = { allowEmptySuccess: false }

  const actual = await readAdminPushRulesetList(
    REPO_CONFIG,
    async (args, options) => {
      calls.push({ args, options })
      return expected
    },
    githubOpts,
  )

  assert.equal(actual, expected)
  assert.deepEqual(calls, [
    {
      args: [
        'api',
        '--include',
        '--hostname',
        'github.com',
        'repos/example-org/example-repo/rulesets',
        '--method',
        'GET',
        '-F',
        'per_page=100',
        '-F',
        'includes_parents=true',
      ],
      options: githubOpts,
    },
  ])
})

test('verifyAdminPushProtection verifies prefetched and fetched rulesets', async () => {
  const apiCalls: Array<{
    args: readonly string[]
    options: unknown
  }> = []
  const detailResponse = makeResponse(
    makeCanonicalRulesetDetail({
      rules: [
        null,
        { type: 'required_linear_history' },
        makeCanonicalRulesetDetail().rules![0],
      ],
    }),
  )

  await verifyAdminPushProtection(
    REPO_CONFIG,
    async (args, options) => {
      apiCalls.push({ args, options })
      return detailResponse
    },
    {
      prefetchedList: makeResponse([
        null,
        'ignored',
        { id: 9, name: 'vowen-main-protection', source_type: 'Organization' },
        { id: 42, name: 'vowen-main-protection', source_type: 'Repository' },
      ]),
      github: { allowEmptySuccess: false },
    },
  )

  assert.equal(apiCalls.length, 1)
  assert.deepEqual(apiCalls[0], {
    args: [
      'api',
      '--include',
      '--hostname',
      'github.com',
      'repos/example-org/example-repo/rulesets/42',
      '--method',
      'GET',
    ],
    options: { allowEmptySuccess: false },
  })

  apiCalls.length = 0
  await verifyAdminPushProtection(REPO_CONFIG, async (args, options) => {
    apiCalls.push({ args, options })
    if (args[4] === 'repos/example-org/example-repo/rulesets') {
      return makeResponse([
        { id: 42, name: 'vowen-main-protection', source_type: 'Repository' },
      ])
    }
    return makeResponse(makeCanonicalRulesetDetail())
  })
  assert.equal(apiCalls.length, 2)
})

test('verifyAdminPushProtection rejects malformed lists, missing/duplicate rulesets, and invalid details', async () => {
  await assert.rejects(
    () =>
      verifyAdminPushProtection(REPO_CONFIG, async () => makeResponse({}), {
        prefetchedList: makeResponse('{bad-json'),
      }),
    /invalid ruleset-list JSON/,
  )

  await assert.rejects(
    () =>
      verifyAdminPushProtection(REPO_CONFIG, async () => makeResponse({}), {
        prefetchedList: makeResponse({ not: 'an-array' }),
      }),
    /ruleset listing was not an array/,
  )

  const missingCases: unknown[][] = [
    [],
    [{ id: 0, name: 'vowen-main-protection', source_type: 'Repository' }],
    [{ id: 1.5, name: 'vowen-main-protection', source_type: 'Repository' }],
    [{ id: '42', name: 'vowen-main-protection', source_type: 'Repository' }],
    [
      { id: 42, name: 'vowen-main-protection', source_type: 'Repository' },
      { id: 43, name: 'vowen-main-protection', source_type: 'Repository' },
    ],
  ]
  for (const list of missingCases) {
    await assert.rejects(
      () =>
        verifyAdminPushProtection(REPO_CONFIG, async () => makeResponse({}), {
          prefetchedList: makeResponse(list),
        }),
      /vowen-main-protection is missing/,
    )
  }

  const prefetchedList = makeResponse([
    { id: 42, name: 'vowen-main-protection', source_type: 'Repository' },
  ])

  const unreadableDetails: Array<string | Record<string, unknown>> = [
    '{not-json',
    makeCanonicalRulesetDetail({ id: 99 }),
    makeCanonicalRulesetDetail({ name: 'other-ruleset' }),
  ]
  for (const detail of unreadableDetails) {
    await assert.rejects(
      () =>
        verifyAdminPushProtection(
          REPO_CONFIG,
          async () => makeResponse(detail),
          { prefetchedList },
        ),
      /vowen-main-protection details were unreadable/,
    )
  }

  const nonCanonicalDetails: Array<Record<string, unknown>> = [
    makeCanonicalRulesetDetail({ enforcement: 'disabled' }),
    makeCanonicalRulesetDetail({ target: 'tag' }),
    makeCanonicalRulesetDetail({ conditions: undefined }),
    makeCanonicalRulesetDetail({ conditions: null }),
    makeCanonicalRulesetDetail({ conditions: { ref_name: null } }),
    makeCanonicalRulesetDetail({
      conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } },
    }),
    makeCanonicalRulesetDetail({
      conditions: {
        ref_name: { include: ['~DEFAULT_BRANCH'], exclude: ['main'] },
      },
    }),
    makeCanonicalRulesetDetail({ rules: [] }),
    makeCanonicalRulesetDetail({
      rules: [{ type: 'pull_request', parameters: null }],
    }),
    makeCanonicalRulesetDetail({
      rules: [
        {
          type: 'pull_request',
          parameters: {
            required_approving_review_count: 2,
            dismiss_stale_reviews_on_push: false,
            require_last_push_approval: false,
            require_code_owner_review: false,
            required_review_thread_resolution: true,
          },
        },
      ],
    }),
  ]
  for (const detail of nonCanonicalDetails) {
    await assert.rejects(
      () =>
        verifyAdminPushProtection(
          REPO_CONFIG,
          async () => makeResponse(detail),
          { prefetchedList },
        ),
      /Managed PR ruleset is not active with one approval on the default branch/,
    )
  }

  const badBypassDetails: Array<Record<string, unknown>> = [
    makeCanonicalRulesetDetail({ bypass_actors: [] }),
    makeCanonicalRulesetDetail({
      bypass_actors: [
        { actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' },
        { actor_id: 7, actor_type: 'User', bypass_mode: 'always' },
      ],
    }),
    makeCanonicalRulesetDetail({
      bypass_actors: [
        { actor_id: 7, actor_type: 'User', bypass_mode: 'always' },
      ],
    }),
  ]
  for (const detail of badBypassDetails) {
    await assert.rejects(
      () =>
        verifyAdminPushProtection(
          REPO_CONFIG,
          async () => makeResponse(detail),
          { prefetchedList },
        ),
      /Admin-only bypass is not effective/,
    )
  }
})
