import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { GhRunner } from '../../../../../.vowen/scripts/github/pr/care/gh.mts'
import type { DeliveryPrRoute } from '../../../../../.vowen/scripts/github/pr/run.mts'

interface PrRunMockState {
  destination?: {
    host: string
    owner: string
    pushUrl: string
    repo: string
  }
  runGh?: GhRunner | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.prRunMocks')
const mockState: PrRunMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const realGhUrl = pathToFileURL(
  path.resolve('.vowen/scripts/github/pr/care/gh.mts'),
).href
const realGitUrl = pathToFileURL(
  path.resolve('.vowen/scripts/github/admin/push/git.mts'),
).href

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pr-run-gh') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { ghRestJson as realGhRestJson } from ${JSON.stringify(realGhUrl)}
          const state = globalThis[Symbol.for('vowen.test.prRunMocks')]
          export async function runGh(args) {
            if (state.runGh) {
              return await state.runGh(args)
            }
            return { exitCode: 1, stdout: '' }
          }
          export function ghRestJson(endpoint, jq, gh = runGh) {
            return realGhRestJson(endpoint, jq, gh)
          }
        `,
      }
    }
    if (url === 'mock:pr-run-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { parseAdminPushDestination } from ${JSON.stringify(realGitUrl)}
          const state = globalThis[Symbol.for('vowen.test.prRunMocks')]
          export { parseAdminPushDestination }
          export function readAdminPushDestination() {
            return state.destination ?? {
              host: 'github.com',
              owner: 'example-org',
              pushUrl: 'https://github.com/example-org/vowen.git',
              repo: 'vowen',
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/github/pr/run.mts')) {
      if (specifier === './care/gh.mts') {
        return { shortCircuit: true, url: 'mock:pr-run-gh' }
      }
      if (specifier === '../admin/push/git.mts') {
        return { shortCircuit: true, url: 'mock:pr-run-git' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  chooseDeliveryRoute,
  ensureDeliveryPr,
  findDeliveryPr,
  parseDeliveryPr,
  readDeliveryDefaultSha,
  resolveDeliveryPrRoute,
} = await import('../../../../../.vowen/scripts/github/pr/run.mts')

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

function makeApiPr(overrides: Record<string, unknown> = {}) {
  return {
    number: 42,
    html_url: 'https://github.com/example-org/vowen/pull/42',
    state: 'open',
    head: {
      ref: 'feat/test',
      sha: SHA_A,
      repo: { full_name: 'example-org/vowen' },
    },
    base: {
      ref: 'main',
      repo: { full_name: 'example-org/vowen' },
    },
    ...overrides,
  }
}

function makeRoute(overrides: Partial<DeliveryPrRoute> = {}): DeliveryPrRoute {
  return {
    repo: 'example-org/vowen',
    defaultBranch: 'main',
    headRepo: 'example-org/vowen',
    sourceBranch: 'feat/test',
    route: 'pr',
    ...overrides,
  }
}

function resetMocks(t: test.TestContext): void {
  t.after(() => {
    mockState.destination = undefined
    mockState.runGh = undefined
  })
}

test('chooseDeliveryRoute selects blocked, admin, or pr route', () => {
  assert.equal(
    chooseDeliveryRoute({
      admin: true,
      push: false,
      sameRepo: true,
      explicitPr: false,
    }),
    'blocked',
  )
  assert.equal(
    chooseDeliveryRoute({
      admin: true,
      push: true,
      sameRepo: true,
      explicitPr: false,
    }),
    'admin',
  )
  assert.equal(
    chooseDeliveryRoute({
      admin: false,
      push: true,
      sameRepo: true,
      explicitPr: false,
    }),
    'pr',
  )
  assert.equal(
    chooseDeliveryRoute({
      admin: true,
      push: true,
      sameRepo: false,
      explicitPr: false,
    }),
    'pr',
  )
  assert.equal(
    chooseDeliveryRoute({
      admin: true,
      push: true,
      sameRepo: true,
      explicitPr: true,
    }),
    'pr',
  )
})

test('readDeliveryDefaultSha returns commit sha and rejects missing or non-commit refs', async t => {
  resetMocks(t)
  const route = makeRoute()

  mockState.runGh = async args => {
    assert.deepEqual(args, [
      'api',
      'repos/example-org/vowen/git/ref/heads/main',
      '--jq',
      '.',
    ])
    return {
      exitCode: 0,
      stdout: JSON.stringify({ object: { type: 'commit', sha: SHA_A } }),
    }
  }
  assert.equal(await readDeliveryDefaultSha({ route }), SHA_A)

  const badResponses = [
    { exitCode: 1, stdout: '' },
    {
      exitCode: 0,
      stdout: JSON.stringify({ object: { type: 'tag', sha: SHA_A } }),
    },
    {
      exitCode: 0,
      stdout: JSON.stringify({ object: { type: 'commit', sha: 'not-a-sha' } }),
    },
  ]
  for (const response of badResponses) {
    await assert.rejects(
      () =>
        readDeliveryDefaultSha({
          route,
          gh: async () => response,
        }),
      /missing or invalid default branch commit/,
    )
  }
})

test('parseDeliveryPr validates PR shape, optional changedFiles, and labels', () => {
  const minimal = parseDeliveryPr(makeApiPr())
  assert.deepEqual(minimal, {
    number: 42,
    url: 'https://github.com/example-org/vowen/pull/42',
    headRepo: 'example-org/vowen',
    headRef: 'feat/test',
    headSha: SHA_A,
    baseRepo: 'example-org/vowen',
    baseRef: 'main',
  })

  const withMeta = parseDeliveryPr(
    makeApiPr({
      changed_files: 65,
      labels: [{ name: 'bug' }, { name: 99 }, {}],
    }),
  )
  assert.equal(withMeta.changedFiles, 65)
  assert.deepEqual(withMeta.labels, ['bug'])

  const invalidChanged = parseDeliveryPr(makeApiPr({ changed_files: -1 }))
  assert.equal('changedFiles' in invalidChanged, false)

  const malformedCases: unknown[] = [
    null,
    makeApiPr({ number: 0 }),
    makeApiPr({ number: 1.5 }),
    makeApiPr({ state: 'closed' }),
    makeApiPr({ html_url: 123 }),
    makeApiPr({ head: { ref: 'a', sha: SHA_A, repo: {} } }),
    makeApiPr({ base: { ref: 'main', repo: {} } }),
    makeApiPr({ head: { ref: 1, sha: SHA_A, repo: { full_name: 'a/b' } } }),
    makeApiPr({ base: { ref: 1, repo: { full_name: 'a/b' } } }),
    makeApiPr({
      head: { ref: 'a', sha: 'bad', repo: { full_name: 'a/b' } },
    }),
  ]
  for (const bad of malformedCases) {
    assert.throws(() => parseDeliveryPr(bad), /closed or malformed PR response/)
  }
})

test('findDeliveryPr resolves paginated and explicit PRs and rejects mismatches', async t => {
  resetMocks(t)
  const route = makeRoute()

  mockState.runGh = async () => ({
    exitCode: 0,
    stdout: JSON.stringify([[]]),
  })
  assert.equal(await findDeliveryPr(route), undefined)

  const matching = makeApiPr()
  const nonMatching = makeApiPr({
    number: 43,
    head: {
      ref: 'other-branch',
      sha: SHA_B,
      repo: { full_name: 'example-org/vowen' },
    },
  })
  const found = await findDeliveryPr(route, {
    gh: async args => {
      assert.ok(args.includes('--paginate'))
      return {
        exitCode: 0,
        stdout: JSON.stringify([[matching, nonMatching]]),
      }
    },
  })
  assert.equal(found?.number, 42)

  const explicit = await findDeliveryPr(makeRoute({ prNumber: 42 }), {
    gh: async args => {
      assert.deepEqual(args, ['api', 'repos/example-org/vowen/pulls/42'])
      return { exitCode: 0, stdout: JSON.stringify(matching) }
    },
  })
  assert.equal(explicit?.number, 42)

  await assert.rejects(
    () =>
      findDeliveryPr(route, {
        gh: async () => ({ exitCode: 2, stdout: '' }),
      }),
    /GitHub exit 2/,
  )

  await assert.rejects(
    () =>
      findDeliveryPr(route, {
        gh: async () => ({
          exitCode: 0,
          stdout: JSON.stringify(['not-array']),
        }),
      }),
    /invalid paginated PR response/,
  )

  await assert.rejects(
    () =>
      findDeliveryPr(route, {
        gh: async () => ({
          exitCode: 0,
          stdout: JSON.stringify([[matching, makeApiPr({ number: 44 })]]),
        }),
      }),
    /ambiguous or mismatched PR identity/,
  )

  await assert.rejects(
    () =>
      findDeliveryPr(makeRoute({ prNumber: 43 }), {
        gh: async () => ({ exitCode: 0, stdout: JSON.stringify(nonMatching) }),
      }),
    /ambiguous or mismatched PR identity/,
  )
})

test('resolveDeliveryPrRoute validates inputs, repo permissions, and routes', async t => {
  resetMocks(t)

  await assert.rejects(
    () =>
      resolveDeliveryPrRoute({
        cwd: '/tmp/repo',
        sourceBranch: '',
      }),
    /invalid repository or source branch/,
  )

  await assert.rejects(
    () =>
      resolveDeliveryPrRoute({
        cwd: '/tmp/repo',
        sourceBranch: 'feat/x',
        targetRepo: 'invalid target repo',
      }),
    /invalid repository or source branch/,
  )

  for (const prNumber of [0, -5, 1.5]) {
    await assert.rejects(
      () =>
        resolveDeliveryPrRoute({
          cwd: '/tmp/repo',
          sourceBranch: 'feat/x',
          prNumber,
        }),
      /invalid explicit PR number/,
    )
  }

  await assert.rejects(
    () =>
      resolveDeliveryPrRoute(
        { cwd: '/tmp/repo', sourceBranch: 'feat/x' },
        {
          gh: async () => ({
            exitCode: 0,
            stdout: JSON.stringify({
              full_name: 'other/repo',
              default_branch: 'main',
              permissions: { admin: true, push: true },
            }),
          }),
        },
      ),
    /missing or invalid repository permissions/,
  )

  mockState.runGh = async args => {
    if (args[1] === 'repos/example-org/vowen') {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          full_name: 'example-org/vowen',
          default_branch: 'main',
          permissions: { admin: true, push: true },
        }),
      }
    }
    return { exitCode: 1, stdout: '' }
  }
  const adminRoute = await resolveDeliveryPrRoute({
    cwd: '/tmp/repo',
    sourceBranch: 'feat/x',
  })
  assert.equal(adminRoute.route, 'admin')
  assert.equal(adminRoute.pr, undefined)

  const blockedRoute = await resolveDeliveryPrRoute(
    { cwd: '/tmp/repo', sourceBranch: 'feat/x' },
    {
      gh: async () => ({
        exitCode: 0,
        stdout: JSON.stringify({
          full_name: 'example-org/vowen',
          default_branch: 'main',
          permissions: { admin: false, push: false },
        }),
      }),
    },
  )
  assert.equal(blockedRoute.route, 'blocked')

  mockState.destination = {
    host: 'github.com',
    owner: 'fork-user',
    pushUrl: 'https://github.com/fork-user/vowen.git',
    repo: 'vowen',
  }
  const crossRepoGh: GhRunner = async args => {
    if (args[1] === 'repos/fork-user/vowen') {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          full_name: 'fork-user/vowen',
          default_branch: 'main',
          permissions: { admin: true, push: true },
        }),
      }
    }
    if (args[1] === 'repos/example-org/vowen') {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          full_name: 'example-org/vowen',
          default_branch: 'main',
          permissions: { admin: false, push: false },
        }),
      }
    }
    return {
      exitCode: 0,
      stdout: JSON.stringify([
        [
          makeApiPr({
            head: {
              ref: 'feat/fork',
              sha: SHA_A,
              repo: { full_name: 'fork-user/vowen' },
            },
          }),
        ],
      ]),
    }
  }
  await assert.rejects(
    () =>
      resolveDeliveryPrRoute(
        {
          cwd: '/tmp/repo',
          sourceBranch: 'main',
          targetRepo: 'example-org/vowen',
        },
        { gh: crossRepoGh },
      ),
    /PR source is the default branch/,
  )

  const prRoute = await resolveDeliveryPrRoute(
    {
      cwd: '/tmp/repo',
      sourceBranch: 'feat/fork',
      targetRepo: 'example-org/vowen',
    },
    { gh: crossRepoGh },
  )
  assert.equal(prRoute.route, 'pr')
  assert.equal(prRoute.prNumber, 42)
  assert.equal(prRoute.pr?.number, 42)

  const noPrRoute = await resolveDeliveryPrRoute(
    {
      cwd: '/tmp/repo',
      sourceBranch: 'feat/new',
      targetRepo: 'example-org/vowen',
      forcePr: true,
    },
    {
      gh: async args => {
        if (String(args[1]).includes('/pulls?')) {
          return { exitCode: 0, stdout: JSON.stringify([[]]) }
        }
        return crossRepoGh(args)
      },
    },
  )
  assert.equal(noPrRoute.route, 'pr')
  assert.equal(noPrRoute.pr, undefined)
  assert.equal(noPrRoute.prNumber, undefined)
})

test('ensureDeliveryPr reuses existing PR, creates new PR, and applies bypass label when needed', async t => {
  resetMocks(t)

  await assert.rejects(
    () =>
      ensureDeliveryPr(makeRoute({ route: 'admin' }), {
        title: 't',
        body: 'b',
      }),
    /route admin/,
  )

  // Existing PR under file limit
  mockState.runGh = async () => ({
    exitCode: 0,
    stdout: JSON.stringify([[makeApiPr({ changed_files: 10 })]]),
  })
  const existing = await ensureDeliveryPr(makeRoute(), {
    title: 'Title',
    body: 'Body',
  })
  assert.equal(existing.number, 42)

  // Existing PR over file limit with bypass label already present
  const alreadyLabeled = await ensureDeliveryPr(
    makeRoute(),
    {
      title: 'Title',
      body: 'Body',
    },
    {
      gh: async () => ({
        exitCode: 0,
        stdout: JSON.stringify([
          [
            makeApiPr({
              changed_files: 70,
              labels: [{ name: 'skip-pr-file-count' }],
            }),
          ],
        ]),
      }),
    },
  )
  assert.deepEqual(alreadyLabeled.labels, ['skip-pr-file-count'])

  // Create new PR + label absent in repo -> returns PR without adding label
  let createdInputDir: string | undefined
  let lookupCount = 0
  const createdNoRepoLabel = await ensureDeliveryPr(
    makeRoute(),
    { title: 'New PR', body: 'PR body' },
    {
      gh: async args => {
        if (args[2] === '--method' && args[3] === 'POST') {
          const inputPath = args[5]!
          createdInputDir = path.dirname(inputPath)
          const payload = JSON.parse(readFileSync(inputPath, 'utf8'))
          assert.deepEqual(payload, {
            title: 'New PR',
            body: 'PR body',
            head: 'example-org:feat/test',
            head_repo: 'vowen',
            base: 'main',
          })
          return { exitCode: 0, stdout: '{}' }
        }
        if (String(args[1]).includes('/labels/')) {
          return { exitCode: 1, stdout: '' }
        }
        lookupCount += 1
        return {
          exitCode: 0,
          stdout: JSON.stringify(
            lookupCount === 1 ? [[]] : [[makeApiPr({ changed_files: 80 })]],
          ),
        }
      },
    },
  )
  assert.equal(createdNoRepoLabel.number, 42)
  assert.equal(existsSync(createdInputDir!), false)

  // Create PR fails to produce a matching open PR -> throws and cleans temp dir
  let failedInputDir: string | undefined
  await assert.rejects(
    () =>
      ensureDeliveryPr(
        makeRoute(),
        { title: 'Fail PR', body: 'Body' },
        {
          gh: async args => {
            if (args[2] === '--method' && args[3] === 'POST') {
              failedInputDir = path.dirname(args[5]!)
              return { exitCode: 1, stdout: '' }
            }
            return { exitCode: 0, stdout: JSON.stringify([[]]) }
          },
        },
      ),
    /PR creation exit 1 without a matching open PR/,
  )
  assert.equal(existsSync(failedInputDir!), false)

  // Apply bypass label successfully (both when labels is undefined and when labels exist)
  for (const initialLabels of [undefined, [{ name: 'ci' }]]) {
    let labelInputDir: string | undefined
    const labeled = await ensureDeliveryPr(
      makeRoute(),
      { title: 'T', body: 'B' },
      {
        gh: async args => {
          if (String(args[1]).includes('/labels/skip-pr-file-count')) {
            return { exitCode: 0, stdout: '"skip-pr-file-count"' }
          }
          if (String(args[1]).endsWith('/issues/42/labels')) {
            labelInputDir = path.dirname(args[5]!)
            const payload = JSON.parse(readFileSync(args[5]!, 'utf8'))
            assert.deepEqual(payload, { labels: ['skip-pr-file-count'] })
            return { exitCode: 0, stdout: '[]' }
          }
          return {
            exitCode: 0,
            stdout: JSON.stringify([
              [
                makeApiPr({
                  changed_files: 61,
                  ...(initialLabels ? { labels: initialLabels } : {}),
                }),
              ],
            ]),
          }
        },
      },
    )
    assert.deepEqual(
      labeled.labels,
      initialLabels ? ['ci', 'skip-pr-file-count'] : ['skip-pr-file-count'],
    )
    assert.equal(existsSync(labelInputDir!), false)
  }

  // Apply bypass label fails with non-zero exit code
  let failedLabelDir: string | undefined
  await assert.rejects(
    () =>
      ensureDeliveryPr(
        makeRoute(),
        { title: 'T', body: 'B' },
        {
          gh: async args => {
            if (String(args[1]).includes('/labels/skip-pr-file-count')) {
              return { exitCode: 0, stdout: '"skip-pr-file-count"' }
            }
            if (String(args[1]).endsWith('/issues/42/labels')) {
              failedLabelDir = path.dirname(args[5]!)
              return { exitCode: 3, stdout: '' }
            }
            return {
              exitCode: 0,
              stdout: JSON.stringify([[makeApiPr({ changed_files: 61 })]]),
            }
          },
        },
      ),
    /could not apply skip-pr-file-count \(GitHub exit 3\)/,
  )
  assert.equal(existsSync(failedLabelDir!), false)
})
