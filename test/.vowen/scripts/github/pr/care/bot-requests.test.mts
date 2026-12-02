import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import type {
  BotCapability,
  BotIdentity,
} from '../../../../../../.vowen/scripts/github/pr/care/bot-capabilities.mts'
import type {
  BotRequest,
  CursorRequestInput,
} from '../../../../../../.vowen/scripts/github/pr/care/bot-requests.mts'
import type { GhRunner } from '../../../../../../.vowen/scripts/github/pr/care/gh.mts'

const previousXdgCacheHome = process.env['XDG_CACHE_HOME']
const tempCacheRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-bot-requests-'))
process.env['XDG_CACHE_HOME'] = tempCacheRoot

const {
  canRequestCursorReview,
  isBotRequestReceipt,
  readCurrentBotEvidence,
  requestCursorReview,
  verifyCurrentBotRevision,
} =
  await import('../../../../../../.vowen/scripts/github/pr/care/bot-requests.mts')

const { acquireBotRequestLock, clearBotState, readBotState, writeBotState } =
  await import('../../../../../../.vowen/scripts/github/pr/care/bot-state.mts')

const BASE_IDENTITY: BotIdentity = {
  host: 'github.com',
  principal: 'octocat',
  repositoryId: 4242,
}

const SUPPORTED_CAPABILITY: BotCapability = {
  actor: 'cursor[bot]',
  authorization: 'supported',
  automatic: 'unknown',
  evidence: ['cursor check observed'],
  observedAt: 1_700_000_000_000,
  state: 'supported',
  trigger: '@cursor review',
}

function makeInput(
  overrides: Partial<CursorRequestInput> = {},
): CursorRequestInput {
  return {
    baseSha: 'base-sha-1',
    capability: SUPPORTED_CAPABILITY,
    headSha: 'head-sha-1',
    identity: BASE_IDENTITY,
    mergeBaseSha: 'merge-base-1',
    pr: 77,
    repo: 'owner/repo',
    ...overrides,
  }
}

function computeLockAndKey(input: CursorRequestInput): {
  key: string
  lockId: string
} {
  const digest = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        host: input.identity.host,
        repositoryId: input.identity.repositoryId,
        pr: input.pr,
        headSha: input.headSha,
      }),
    )
    .digest('hex')
  return {
    key: `vowen:pr-care:bot-request:v1:${digest}`,
    lockId: digest,
  }
}

function makeReceipt(
  input: CursorRequestInput,
  overrides: Partial<BotRequest> = {},
): BotRequest {
  return {
    baseSha: input.baseSha,
    headSha: input.headSha,
    mergeBaseSha: input.mergeBaseSha,
    observedAt: 1_700_000_000_123,
    pr: input.pr,
    state: 'requested',
    ...overrides,
  }
}

type GhResponder = (
  args: readonly string[],
) =>
  | { exitCode: number; stdout: string }
  | Promise<{ exitCode: number; stdout: string }>

function createGhMock(responder: GhResponder): {
  calls: Array<readonly string[]>
  gh: GhRunner
} {
  const calls: Array<readonly string[]> = []
  const gh: GhRunner = async args => {
    calls.push(args)
    return responder(args)
  }
  return { calls, gh }
}

const DEFAULT_PULL_PAYLOAD = JSON.stringify({
  base: { sha: 'base-sha-1' },
  draft: false,
  head: { sha: 'head-sha-1' },
  state: 'open',
})

function defaultEvidenceResponder(options: {
  checks?: { exitCode: number; stdout: string }
  comments?: { exitCode: number; stdout: string }
  compare?: { exitCode: number; stdout: string }
  postComment?: { exitCode: number; stdout: string }
  pull?: { exitCode: number; stdout: string }
  reviews?: { exitCode: number; stdout: string }
}): GhResponder {
  const routes: Array<{
    match: (joined: string, args: readonly string[]) => boolean
    response: { exitCode: number; stdout: string }
  }> = [
    {
      match: joined => joined.includes('/reviews?'),
      response: options.reviews ?? { exitCode: 0, stdout: '[[]]' },
    },
    {
      match: joined => joined.includes('/check-runs?'),
      response: options.checks ?? { exitCode: 0, stdout: '[[]]' },
    },
    {
      match: (joined, args) =>
        joined.includes('/comments?') && !args.includes('-f'),
      response: options.comments ?? { exitCode: 0, stdout: '[[]]' },
    },
    {
      match: (joined, args) =>
        joined.includes('/pulls/') && args.includes('--jq'),
      response: options.pull ?? { exitCode: 0, stdout: DEFAULT_PULL_PAYLOAD },
    },
    {
      match: (joined, args) =>
        joined.includes('/compare/') && args.includes('--jq'),
      response: options.compare ?? {
        exitCode: 0,
        stdout: JSON.stringify('merge-base-1'),
      },
    },
    {
      match: (joined, args) =>
        joined.includes('/comments') && args.includes('-f'),
      response: options.postComment ?? { exitCode: 0, stdout: '{"id":101}' },
    },
  ]

  return args => {
    const joined = args.join(' ')
    const matched = routes.find(route => route.match(joined, args))
    if (!matched) {
      throw new Error(`Unexpected gh invocation: ${joined}`)
    }
    return matched.response
  }
}

test.afterEach(async () => {
  await clearBotState('vowen:pr-care:bot-request:v1:')
})

test.after(() => {
  if (previousXdgCacheHome === undefined) {
    delete process.env['XDG_CACHE_HOME']
  } else {
    process.env['XDG_CACHE_HOME'] = previousXdgCacheHome
  }
  rmSync(tempCacheRoot, { recursive: true, force: true })
})

test('isBotRequestReceipt validates structure, types, states, and optional fields', () => {
  const input = makeInput()
  assert.equal(isBotRequestReceipt(null, input), false)
  assert.equal(isBotRequestReceipt('not-an-object', input), false)
  assert.equal(
    isBotRequestReceipt({ ...makeReceipt(input), pr: 999 }, input),
    false,
  )
  assert.equal(
    isBotRequestReceipt({ ...makeReceipt(input), headSha: 123 }, input),
    false,
  )
  assert.equal(
    isBotRequestReceipt({ ...makeReceipt(input), baseSha: null }, input),
    false,
  )
  assert.equal(
    isBotRequestReceipt({ ...makeReceipt(input), mergeBaseSha: false }, input),
    false,
  )
  assert.equal(
    isBotRequestReceipt(
      { ...makeReceipt(input), observedAt: Number.NaN },
      input,
    ),
    false,
  )
  assert.equal(
    isBotRequestReceipt({ ...makeReceipt(input), state: 'bogus' }, input),
    false,
  )
  assert.equal(
    isBotRequestReceipt(
      { ...makeReceipt(input), triggerCommentId: '123' },
      input,
    ),
    false,
  )
  assert.equal(
    isBotRequestReceipt({ ...makeReceipt(input), limitation: 42 }, input),
    false,
  )

  for (const state of [
    'requested',
    'running',
    'completed',
    'failed',
    'stale',
    'unknown',
  ] as const) {
    assert.equal(
      isBotRequestReceipt(
        makeReceipt(input, {
          limitation: 'note',
          state,
          triggerCommentId: 55,
        }),
        input,
      ),
      true,
    )
  }
})

test('canRequestCursorReview requires supported state, authorization, trigger, and evidence', () => {
  assert.equal(canRequestCursorReview(makeInput()), true)
  assert.equal(
    canRequestCursorReview(
      makeInput({
        capability: { ...SUPPORTED_CAPABILITY, state: 'unknown' },
      }),
    ),
    false,
  )
  assert.equal(
    canRequestCursorReview(
      makeInput({
        capability: { ...SUPPORTED_CAPABILITY, authorization: 'unsupported' },
      }),
    ),
    false,
  )
  assert.equal(
    canRequestCursorReview(
      makeInput({
        capability: { ...SUPPORTED_CAPABILITY, trigger: null },
      }),
    ),
    false,
  )
  assert.equal(
    canRequestCursorReview(
      makeInput({
        capability: { ...SUPPORTED_CAPABILITY, evidence: [] },
      }),
    ),
    false,
  )
})

test('readCurrentBotEvidence inspects reviews, check-runs, and comments with pagination shapes', async () => {
  const input = makeInput()

  // Reviews endpoint failure / empty / invalid JSON -> undefined
  for (const reviews of [
    { exitCode: 1, stdout: '' },
    { exitCode: 0, stdout: '   ' },
    { exitCode: 0, stdout: '{bad json' },
  ]) {
    const { gh } = createGhMock(defaultEvidenceResponder({ reviews }))
    assert.equal(await readCurrentBotEvidence(input, gh), undefined)
  }

  // Reviews match cursor[bot] with marker and headSha (with single-object page fallback)
  {
    const { gh } = createGhMock(
      defaultEvidenceResponder({
        reviews: {
          exitCode: 0,
          stdout: JSON.stringify([
            { user: { login: 'other' }, body: 'hi' },
            [
              { user: { login: 'cursor[bot]' }, body: 123 },
              {
                user: { login: 'cursor[bot]' },
                body: `<!-- BUGBOT_REVIEW --> for commit ${input.headSha}`,
              },
            ],
          ]),
        },
      }),
    )
    assert.equal(await readCurrentBotEvidence(input, gh), 'completed')
  }

  // Check-runs failure -> undefined
  {
    const { gh } = createGhMock(
      defaultEvidenceResponder({
        checks: { exitCode: 1, stdout: 'err' },
      }),
    )
    assert.equal(await readCurrentBotEvidence(input, gh), undefined)
  }

  // Check-runs: in_progress and queued -> 'running'; neutral/success -> 'completed'; failure -> 'failed'
  for (const [status, conclusion, expected] of [
    ['in_progress', null, 'running'],
    ['queued', null, 'running'],
    ['completed', 'neutral', 'completed'],
    ['completed', 'success', 'completed'],
    ['completed', 'failure', 'failed'],
  ] as const) {
    const { gh } = createGhMock(
      defaultEvidenceResponder({
        checks: {
          exitCode: 0,
          stdout: JSON.stringify([
            { notCheckRuns: true },
            {
              check_runs: [
                { app: { slug: 'other' }, status: 'in_progress' },
                { app: { slug: 'cursor' }, status, conclusion },
              ],
            },
          ]),
        },
      }),
    )
    assert.equal(await readCurrentBotEvidence(input, gh), expected)
  }

  // Comments failure -> undefined
  {
    const { gh } = createGhMock(
      defaultEvidenceResponder({
        comments: { exitCode: 1, stdout: '' },
      }),
    )
    assert.equal(await readCurrentBotEvidence(input, gh), undefined)
  }

  // Marked trigger comment from non-bot -> 'requested'
  {
    const { gh } = createGhMock(
      defaultEvidenceResponder({
        comments: {
          exitCode: 0,
          stdout: JSON.stringify([
            [
              { user: { login: 'cursor[bot]' }, body: 42 },
              {
                user: { login: 'octocat' },
                body: `@cursor review\n\n<!-- PR_CARE_REQUEST head=${input.headSha} base=${input.baseSha} mergeBase=${input.mergeBaseSha} -->`,
              },
            ],
          ]),
        },
      }),
    )
    assert.equal(await readCurrentBotEvidence(input, gh), 'requested')
  }

  // Unmarked trigger comment from non-bot -> 'ambiguous'
  {
    const { gh } = createGhMock(
      defaultEvidenceResponder({
        comments: {
          exitCode: 0,
          stdout: JSON.stringify([
            [
              { user: { login: 'cursor[bot]' }, body: '@cursor review' },
              { user: { login: 'octocat' }, body: '  @cursor review  ' },
            ],
          ]),
        },
      }),
    )
    assert.equal(await readCurrentBotEvidence(input, gh), 'ambiguous')
  }

  // No matching comments -> 'unknown'
  {
    const { gh } = createGhMock(
      defaultEvidenceResponder({
        comments: {
          exitCode: 0,
          stdout: JSON.stringify([
            [{ user: { login: 'octocat' }, body: 'lgtm' }],
          ]),
        },
      }),
    )
    assert.equal(await readCurrentBotEvidence(input, gh), 'unknown')
  }
})

test('verifyCurrentBotRevision checks PR state, draft, shas, and merge base', async () => {
  const input = makeInput()

  // Missing pull -> undefined
  {
    const { gh } = createGhMock(
      defaultEvidenceResponder({ pull: { exitCode: 1, stdout: '' } }),
    )
    assert.equal(await verifyCurrentBotRevision(input, gh), undefined)
  }

  // Closed, draft, mismatched base, mismatched head -> stale
  for (const pullPayload of [
    {
      state: 'closed',
      draft: false,
      base: { sha: 'base-sha-1' },
      head: { sha: 'head-sha-1' },
    },
    {
      state: 'open',
      draft: true,
      base: { sha: 'base-sha-1' },
      head: { sha: 'head-sha-1' },
    },
    {
      state: 'open',
      draft: false,
      base: { sha: 'other-base' },
      head: { sha: 'head-sha-1' },
    },
    {
      state: 'open',
      draft: false,
      base: { sha: 'base-sha-1' },
      head: { sha: 'other-head' },
    },
  ]) {
    const { gh } = createGhMock(
      defaultEvidenceResponder({
        pull: { exitCode: 0, stdout: JSON.stringify(pullPayload) },
      }),
    )
    assert.equal(await verifyCurrentBotRevision(input, gh), 'stale')
  }

  // Non-string mergeBase -> undefined
  {
    const { gh } = createGhMock(
      defaultEvidenceResponder({
        compare: { exitCode: 0, stdout: JSON.stringify({ unexpected: true }) },
      }),
    )
    assert.equal(await verifyCurrentBotRevision(input, gh), undefined)
  }

  // Mismatched mergeBase -> stale
  {
    const { gh } = createGhMock(
      defaultEvidenceResponder({
        compare: { exitCode: 0, stdout: JSON.stringify('other-merge-base') },
      }),
    )
    assert.equal(await verifyCurrentBotRevision(input, gh), 'stale')
  }

  // Matching mergeBase -> current
  {
    const { gh } = createGhMock(defaultEvidenceResponder({}))
    assert.equal(await verifyCurrentBotRevision(input, gh), 'current')
  }
})

test('requestCursorReview handles lock contention with and without valid saved receipts', async t => {
  const input = makeInput({ pr: 101 })
  const { key, lockId } = computeLockAndKey(input)
  const release = await acquireBotRequestLock(lockId)
  t.after(async () => {
    await release()
  })

  const { gh } = createGhMock(() => {
    throw new Error('gh should not be called while lock is busy')
  })

  // No saved receipt -> unknown
  const missing = await requestCursorReview(input, gh)
  assert.equal(missing.state, 'unknown')
  assert.equal(missing.pr, 101)

  // Invalid JSON in saved receipt -> unknown
  await writeBotState(key, '{broken')
  const broken = await requestCursorReview(input, gh)
  assert.equal(broken.state, 'unknown')

  // Valid receipt with matching baseSha and mergeBaseSha -> returned as-is
  await writeBotState(
    key,
    JSON.stringify(makeReceipt(input, { state: 'running' })),
  )
  const matching = await requestCursorReview(input, gh)
  assert.equal(matching.state, 'running')

  // Valid receipt with mismatched baseSha -> marked stale
  await writeBotState(
    key,
    JSON.stringify(
      makeReceipt(input, { baseSha: 'old-base', state: 'running' }),
    ),
  )
  const staleBase = await requestCursorReview(input, gh)
  assert.equal(staleBase.state, 'stale')

  // Valid receipt with mismatched mergeBaseSha -> marked stale
  await writeBotState(
    key,
    JSON.stringify(
      makeReceipt(input, { mergeBaseSha: 'old-merge', state: 'requested' }),
    ),
  )
  const staleMerge = await requestCursorReview(input, gh)
  assert.equal(staleMerge.state, 'stale')
})

test('requestCursorReview handles fresh evidence states, dryRun, capability gates, and posting outcomes', async () => {
  // Evidence unavailable (undefined) -> unknown, not persisted
  {
    const input = makeInput({ pr: 201 })
    const { key } = computeLockAndKey(input)
    const { gh } = createGhMock(
      defaultEvidenceResponder({ reviews: { exitCode: 1, stdout: '' } }),
    )
    const result = await requestCursorReview(input, gh)
    assert.equal(result.state, 'unknown')
    assert.equal(result.limitation, undefined)
    assert.equal(await readBotState(key), undefined)
  }

  // Evidence ambiguous -> unknown with limitation, not persisted
  {
    const input = makeInput({ pr: 202 })
    const { key } = computeLockAndKey(input)
    const { gh } = createGhMock(
      defaultEvidenceResponder({
        comments: {
          exitCode: 0,
          stdout: JSON.stringify([
            [{ user: { login: 'u' }, body: '@cursor review' }],
          ]),
        },
      }),
    )
    const result = await requestCursorReview(input, gh)
    assert.equal(result.state, 'unknown')
    assert.match(result.limitation ?? '', /unknown head scope/)
    assert.equal(await readBotState(key), undefined)
  }

  // Live evidence already running -> persisted and returned without posting
  {
    const input = makeInput({ pr: 203 })
    const { key } = computeLockAndKey(input)
    const { calls, gh } = createGhMock(
      defaultEvidenceResponder({
        checks: {
          exitCode: 0,
          stdout: JSON.stringify([
            [{ app: { slug: 'cursor' }, status: 'in_progress' }],
          ]),
        },
      }),
    )
    const result = await requestCursorReview(input, gh)
    assert.equal(result.state, 'running')
    assert.ok(await readBotState(key))
    assert.equal(
      calls.some(c => c.includes('-f')),
      false,
    )
  }

  // Evidence unknown + dryRun or unsupported capability -> unknown, no post
  {
    const dryInput = makeInput({ pr: 204, dryRun: true })
    const { calls: dryCalls, gh: dryGh } = createGhMock(
      defaultEvidenceResponder({}),
    )
    const dryRes = await requestCursorReview(dryInput, dryGh)
    assert.equal(dryRes.state, 'unknown')
    assert.equal(
      dryCalls.some(c => c.includes('-f')),
      false,
    )

    const unsupportedInput = makeInput({
      pr: 205,
      capability: { ...SUPPORTED_CAPABILITY, authorization: 'unsupported' },
    })
    const { calls: unsupCalls, gh: unsupGh } = createGhMock(
      defaultEvidenceResponder({}),
    )
    const unsupRes = await requestCursorReview(unsupportedInput, unsupGh)
    assert.equal(unsupRes.state, 'unknown')
    assert.equal(
      unsupCalls.some(c => c.includes('-f')),
      false,
    )
  }

  // Post flow: verifyCurrentBotRevision returns stale -> writes stale receipt
  {
    const input = makeInput({ pr: 206 })
    const { key } = computeLockAndKey(input)
    const { gh } = createGhMock(
      defaultEvidenceResponder({
        pull: {
          exitCode: 0,
          stdout: JSON.stringify({ state: 'closed' }),
        },
      }),
    )
    const result = await requestCursorReview(input, gh)
    assert.equal(result.state, 'stale')
    const saved = JSON.parse(
      (await readBotState(key))!.toString('utf8'),
    ) as BotRequest
    assert.equal(saved.state, 'stale')
  }

  // Post flow: verifyCurrentBotRevision returns undefined -> clears reserved receipt, returns unknown
  {
    const input = makeInput({ pr: 207 })
    const { key } = computeLockAndKey(input)
    const { gh } = createGhMock(
      defaultEvidenceResponder({
        pull: { exitCode: 1, stdout: '' },
      }),
    )
    const result = await requestCursorReview(input, gh)
    assert.equal(result.state, 'unknown')
    assert.equal(await readBotState(key), undefined)
  }

  // Post flow: POST fails, reconciled live evidence is running -> writes running
  {
    const input = makeInput({ pr: 208 })
    let commentReads = 0
    const { gh } = createGhMock(args => {
      const joined = args.join(' ')
      if (joined.includes('/reviews?')) {
        return { exitCode: 0, stdout: '[[]]' }
      }
      if (joined.includes('/check-runs?')) {
        return commentReads === 0
          ? { exitCode: 0, stdout: '[[]]' }
          : {
              exitCode: 0,
              stdout: JSON.stringify([
                [{ app: { slug: 'cursor' }, status: 'in_progress' }],
              ]),
            }
      }
      if (joined.includes('/comments?') && !args.includes('-f')) {
        commentReads += 1
        return { exitCode: 0, stdout: '[[]]' }
      }
      if (joined.includes('/comments') && args.includes('-f')) {
        return { exitCode: 1, stdout: 'post error' }
      }
      return defaultEvidenceResponder({})(args)
    })
    const result = await requestCursorReview(input, gh)
    assert.equal(result.state, 'running')
  }

  // Post flow: POST fails, reconciled live evidence is undefined -> writes unknown
  {
    const input = makeInput({ pr: 209 })
    let reviewsReads = 0
    const { gh } = createGhMock(args => {
      const joined = args.join(' ')
      if (joined.includes('/reviews?')) {
        reviewsReads += 1
        return reviewsReads === 1
          ? { exitCode: 0, stdout: '[[]]' }
          : { exitCode: 1, stdout: '' }
      }
      if (joined.includes('/comments') && args.includes('-f')) {
        return { exitCode: 1, stdout: '' }
      }
      return defaultEvidenceResponder({})(args)
    })
    const result = await requestCursorReview(input, gh)
    assert.equal(result.state, 'unknown')
  }

  // Post flow: POST succeeds with numeric id and unknown reconciled evidence -> requested + triggerCommentId
  {
    const input = makeInput({ pr: 210 })
    const { gh } = createGhMock(
      defaultEvidenceResponder({
        postComment: { exitCode: 0, stdout: JSON.stringify({ id: 9876 }) },
      }),
    )
    const result = await requestCursorReview(input, gh)
    assert.equal(result.state, 'requested')
    assert.equal(result.triggerCommentId, 9876)
  }

  // Post flow: POST succeeds with non-JSON stdout and reconciled running evidence -> running without triggerCommentId
  {
    const input = makeInput({ pr: 211 })
    let checkReads = 0
    const { gh } = createGhMock(args => {
      const joined = args.join(' ')
      if (joined.includes('/check-runs?')) {
        checkReads += 1
        return checkReads === 1
          ? { exitCode: 0, stdout: '[[]]' }
          : {
              exitCode: 0,
              stdout: JSON.stringify([
                [{ app: { slug: 'cursor' }, status: 'queued' }],
              ]),
            }
      }
      if (joined.includes('/comments') && args.includes('-f')) {
        return { exitCode: 0, stdout: '' }
      }
      return defaultEvidenceResponder({})(args)
    })
    const result = await requestCursorReview(input, gh)
    assert.equal(result.state, 'running')
    assert.equal(result.triggerCommentId, undefined)
  }
})

test('requestCursorReview reconciles and refreshes saved bot receipts', async () => {
  // Corrupted JSON or invalid receipt schema is removed and replaced via createBotRequest
  {
    const input = makeInput({ pr: 301 })
    const { key } = computeLockAndKey(input)
    await writeBotState(key, 'not-json')
    const { gh } = createGhMock(
      defaultEvidenceResponder({
        checks: {
          exitCode: 0,
          stdout: JSON.stringify([
            [
              {
                app: { slug: 'cursor' },
                status: 'completed',
                conclusion: 'success',
              },
            ],
          ]),
        },
      }),
    )
    const res1 = await requestCursorReview(input, gh)
    assert.equal(res1.state, 'completed')

    await writeBotState(key, JSON.stringify({ pr: 9999 }))
    const res2 = await requestCursorReview(input, gh)
    assert.equal(res2.state, 'completed')
  }

  // Saved receipt with SHA mismatch becomes stale
  {
    const input = makeInput({ pr: 302 })
    const { key } = computeLockAndKey(input)
    await writeBotState(
      key,
      JSON.stringify(makeReceipt(input, { baseSha: 'previous-base' })),
    )
    const { gh } = createGhMock(() => {
      throw new Error('gh should not be called for SHA mismatch')
    })
    const result = await requestCursorReview(input, gh)
    assert.equal(result.state, 'stale')
  }

  // Saved receipt already marked stale is returned immediately
  {
    const input = makeInput({ pr: 303 })
    const { key } = computeLockAndKey(input)
    await writeBotState(
      key,
      JSON.stringify(makeReceipt(input, { state: 'stale' })),
    )
    const { gh } = createGhMock(() => {
      throw new Error('gh should not be called for already-stale receipt')
    })
    const result = await requestCursorReview(input, gh)
    assert.equal(result.state, 'stale')
  }

  // Saved receipt in 'failed' state falls through to createBotRequest
  {
    const input = makeInput({ pr: 304 })
    const { key } = computeLockAndKey(input)
    await writeBotState(
      key,
      JSON.stringify(makeReceipt(input, { state: 'failed' })),
    )
    const { gh } = createGhMock(
      defaultEvidenceResponder({
        checks: {
          exitCode: 0,
          stdout: JSON.stringify([
            [
              {
                app: { slug: 'cursor' },
                status: 'completed',
                conclusion: 'neutral',
              },
            ],
          ]),
        },
      }),
    )
    const result = await requestCursorReview(input, gh)
    assert.equal(result.state, 'completed')
  }

  // Refresh saved receipt when live evidence is undefined, ambiguous, unknown, or concrete
  {
    const input = makeInput({ pr: 305 })
    const { key } = computeLockAndKey(input)
    await writeBotState(
      key,
      JSON.stringify(makeReceipt(input, { state: 'requested' })),
    )

    const { gh: ghUnavailable } = createGhMock(
      defaultEvidenceResponder({ reviews: { exitCode: 1, stdout: '' } }),
    )
    const r1 = await requestCursorReview(input, ghUnavailable)
    assert.equal(r1.state, 'requested')
    assert.match(r1.limitation ?? '', /Live GitHub evidence is unavailable/)

    const { gh: ghAmbiguous } = createGhMock(
      defaultEvidenceResponder({
        comments: {
          exitCode: 0,
          stdout: JSON.stringify([
            [{ user: { login: 'u' }, body: '@cursor review' }],
          ]),
        },
      }),
    )
    const r2 = await requestCursorReview(input, ghAmbiguous)
    assert.equal(r2.state, 'requested')
    assert.match(r2.limitation ?? '', /unknown head scope/)

    const { gh: ghUnknown } = createGhMock(defaultEvidenceResponder({}))
    const r3 = await requestCursorReview(input, ghUnknown)
    assert.equal(r3.state, 'requested')
    assert.match(r3.limitation ?? '', /did not confirm a current bot run/)

    const { gh: ghCompleted } = createGhMock(
      defaultEvidenceResponder({
        checks: {
          exitCode: 0,
          stdout: JSON.stringify([
            [
              {
                app: { slug: 'cursor' },
                status: 'completed',
                conclusion: 'success',
              },
            ],
          ]),
        },
      }),
    )
    const r4 = await requestCursorReview(input, ghCompleted)
    assert.equal(r4.state, 'completed')
    const persisted = JSON.parse(
      (await readBotState(key))!.toString('utf8'),
    ) as BotRequest
    assert.equal(persisted.state, 'completed')
  }
})
