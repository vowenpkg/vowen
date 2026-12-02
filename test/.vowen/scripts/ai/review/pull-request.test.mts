import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'

type MockSpawnCall = {
  readonly args: readonly string[]
  readonly command: string
}

let mockSpawnQueue: Array<{ readonly stdout: unknown }> = []
const recordedSpawnCalls: MockSpawnCall[] = []

Object.assign(globalThis, {
  __vowenPrSpawn(command: string, args: readonly string[]) {
    recordedSpawnCalls.push({ args, command })
    const next = mockSpawnQueue.shift()
    if (!next) {
      throw new Error('Unexpected spawn call in pull-request test')
    }
    return Promise.resolve(next)
  },
})

const MOCK_CHILD_PROCESS = 'vowen-mock://pull-request/child-process.mts'

registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_CHILD_PROCESS) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function spawn(command, args) {
          return globalThis.__vowenPrSpawn(command, args)
        }`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../../process/child-process.mts' &&
      context.parentURL?.endsWith('/review/pull-request.mts')
    ) {
      return { shortCircuit: true, url: MOCK_CHILD_PROCESS }
    }
    return nextResolve(specifier, context)
  },
})

const { parseReviewPullRequest, readReviewPullRequest } =
  await import('../../../../../.vowen/scripts/ai/review/pull-request.mts')

function validPrJson(
  overrides: Readonly<Record<string, unknown>> = {},
): string {
  return JSON.stringify({
    baseRefName: 'main',
    baseRefOid: '1111111111111111111111111111111111111111',
    body: 'PR body text',
    headRefName: 'feature/fix',
    headRefOid: '2222222222222222222222222222222222222222',
    number: 42,
    statusCheckRollup: [
      { conclusion: 'SUCCESS', name: 'ci/lint' },
      { context: 'ci/build', state: 'PENDING' },
      { name: 'ci/custom' },
      { state: 'SUCCESS' },
      'not-an-object',
    ],
    title: 'Fix PR parsing',
    url: 'https://github.com/org/repo/pull/42',
    ...overrides,
  })
}

describe('ai/review/pull-request', () => {
  it('parses valid PR JSON including statusCheckRollup variants and optional body', () => {
    const parsed = parseReviewPullRequest(validPrJson(), 'org/repo')
    assert.deepEqual(parsed, {
      baseRef: 'main',
      baseSha: '1111111111111111111111111111111111111111',
      checks: [
        { name: 'ci/lint', state: 'SUCCESS' },
        { name: 'ci/build', state: 'PENDING' },
        { name: 'ci/custom', state: 'unknown' },
      ],
      description: 'PR body text',
      headRef: 'feature/fix',
      headSha: '2222222222222222222222222222222222222222',
      number: 42,
      repository: 'org/repo',
      title: 'Fix PR parsing',
      url: 'https://github.com/org/repo/pull/42',
    })

    const minimal = parseReviewPullRequest(
      validPrJson({ body: null, statusCheckRollup: 'invalid' }),
      'org/repo',
    )
    assert.equal(minimal.description, '')
    assert.deepEqual(minimal.checks, [])
  })

  it('rejects malformed JSON, non-objects, invalid PR numbers, and missing required fields', () => {
    assert.throws(
      () => parseReviewPullRequest('{', 'org/repo'),
      /Saw: invalid JSON/,
    )
    assert.throws(
      () => parseReviewPullRequest('[]', 'org/repo'),
      /Saw: non-object result/,
    )
    assert.throws(
      () => parseReviewPullRequest('null', 'org/repo'),
      /Saw: non-object result/,
    )
    assert.throws(
      () => parseReviewPullRequest(validPrJson({ number: '42' }), 'org/repo'),
      /Saw: invalid PR number/,
    )
    assert.throws(
      () => parseReviewPullRequest(validPrJson({ number: 1.5 }), 'org/repo'),
      /Saw: invalid PR number/,
    )

    for (const key of [
      'url',
      'title',
      'baseRefOid',
      'headRefOid',
      'baseRefName',
      'headRefName',
    ]) {
      assert.throws(
        () => parseReviewPullRequest(validPrJson({ [key]: '' }), 'org/repo'),
        new RegExp(`Where: GitHub response field ${key}`),
      )
      assert.throws(
        () =>
          parseReviewPullRequest(validPrJson({ [key]: undefined }), 'org/repo'),
        new RegExp(`Where: GitHub response field ${key}`),
      )
    }
  })

  it('reads PR metadata via mocked gh commands and handles missing stdout', async () => {
    recordedSpawnCalls.length = 0
    mockSpawnQueue = [
      { stdout: JSON.stringify({ id: 'R_1', nameWithOwner: 'org/repo' }) },
      { stdout: validPrJson() },
    ]

    const pr = await readReviewPullRequest(42)
    assert.equal(pr.number, 42)
    assert.equal(pr.repository, 'org/repo')
    assert.deepEqual(recordedSpawnCalls, [
      { args: ['repo', 'view', '--json', 'nameWithOwner,id'], command: 'gh' },
      {
        args: [
          'pr',
          'view',
          '42',
          '--repo',
          'org/repo',
          '--json',
          'number,title,body,url,baseRefOid,headRefOid,baseRefName,headRefName,statusCheckRollup',
        ],
        command: 'gh',
      },
    ])

    mockSpawnQueue = [{ stdout: undefined }]
    await assert.rejects(() => readReviewPullRequest(42), /Saw: invalid JSON/)

    mockSpawnQueue = [
      { stdout: JSON.stringify({ nameWithOwner: 'org/repo' }) },
      { stdout: undefined },
    ]
    await assert.rejects(() => readReviewPullRequest(42), /Saw: invalid JSON/)
  })
})
