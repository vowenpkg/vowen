import crypto from 'node:crypto'
import path from 'node:path'

import { safeGet } from '@fleet/lib-stable/cacache/read'
import { put, remove } from '@fleet/lib-stable/cacache/write'
import { getFleetCacacheDir as getKeelCacacheDir } from '@fleet/lib-stable/paths/socket'
import { processLock } from '@fleet/lib-stable/process/lock-instance'

import { ghRestJson, runGh } from './gh.mts'

import type { GhRunner } from './gh.mts'
import type { BotCapability, BotIdentity } from './bot-capabilities.mts'

export type BotRequestState =
  | 'requested'
  | 'running'
  | 'completed'
  | 'failed'
  | 'stale'
  | 'unknown'

export interface BotRequest {
  readonly baseSha: string
  readonly headSha: string
  readonly mergeBaseSha: string
  readonly observedAt: number
  readonly pr: number
  readonly state: BotRequestState
  readonly limitation?: string | undefined
  readonly triggerCommentId?: number | undefined
}

export interface CursorRequestInput {
  readonly capability: BotCapability
  readonly dryRun?: boolean | undefined
  readonly identity: BotIdentity
  readonly baseSha: string
  readonly headSha: string
  readonly mergeBaseSha: string
  readonly pr: number
  readonly repo: string
}

const PREFIX = 'keel:pr-care:bot-request:v1:'
const MARKER = '<!-- BUGBOT_REVIEW -->'
type LiveEvidence = BotRequestState | 'ambiguous' | undefined

function requestKey(input: CursorRequestInput): string {
  const key = crypto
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
  return `${PREFIX}${key}`
}

async function paginatedRows(
  endpoint: string,
  gh: GhRunner,
): Promise<ReadonlyArray<Record<string, unknown>> | undefined> {
  const result = await gh(['api', '--paginate', '--slurp', endpoint])
  if (result.exitCode !== 0 || !result.stdout.trim()) {
    return undefined
  }
  try {
    const pages = JSON.parse(result.stdout) as unknown[]
    return pages.flatMap(page => {
      if (Array.isArray(page)) {
        return page
      }
      if (page !== null && typeof page === 'object') {
        const rows = (page as { check_runs?: unknown[] | undefined }).check_runs
        if (Array.isArray(rows)) {
          return rows
        }
      }
      return [page]
    }) as Array<Record<string, unknown>>
  } catch {
    return undefined
  }
}

export function isBotRequestReceipt(
  value: unknown,
  input: CursorRequestInput,
): value is BotRequest {
  if (!value || typeof value !== 'object') {
    return false
  }
  const receipt = value as Partial<BotRequest>
  return (
    receipt.pr === input.pr &&
    typeof receipt.headSha === 'string' &&
    typeof receipt.baseSha === 'string' &&
    typeof receipt.mergeBaseSha === 'string' &&
    typeof receipt.observedAt === 'number' &&
    Number.isFinite(receipt.observedAt) &&
    [
      'requested',
      'running',
      'completed',
      'failed',
      'stale',
      'unknown',
    ].includes(String(receipt.state)) &&
    (receipt.triggerCommentId === undefined ||
      typeof receipt.triggerCommentId === 'number') &&
    (receipt.limitation === undefined || typeof receipt.limitation === 'string')
  )
}

export async function readCurrentBotEvidence(
  input: CursorRequestInput,
  gh: GhRunner,
): Promise<LiveEvidence> {
  const reviews = await paginatedRows(
    `repos/${input.repo}/pulls/${input.pr}/reviews?per_page=100`,
    gh,
  )
  if (!reviews) {
    return undefined
  }
  const matching = reviews.filter(review => {
    const login = (review['user'] as { login?: string | undefined } | undefined)
      ?.login
    const body = typeof review['body'] === 'string' ? review['body'] : ''
    return (
      login === 'cursor[bot]' &&
      body.includes(MARKER) &&
      body.includes(`for commit ${input.headSha}`)
    )
  })
  if (matching.length) {
    return 'completed'
  }
  const checks = await paginatedRows(
    `repos/${input.repo}/commits/${input.headSha}/check-runs?per_page=100`,
    gh,
  )
  if (!checks) {
    return undefined
  }
  const cursorChecks = checks.filter(check => {
    const appSlug = (check['app'] as { slug?: string | undefined } | undefined)
      ?.slug
    return appSlug === 'cursor'
  })
  if (
    cursorChecks.some(
      check =>
        check['status'] === 'in_progress' || check['status'] === 'queued',
    )
  ) {
    return 'running'
  }
  const completed = cursorChecks.find(check => check['status'] === 'completed')
  if (completed) {
    return completed['conclusion'] === 'neutral' ||
      completed['conclusion'] === 'success'
      ? 'completed'
      : 'failed'
  }
  const comments = await paginatedRows(
    `repos/${input.repo}/issues/${input.pr}/comments?per_page=100`,
    gh,
  )
  if (!comments) {
    return undefined
  }
  const requested = comments.some(comment => {
    const body = typeof comment['body'] === 'string' ? comment['body'] : ''
    const login = (
      comment['user'] as { login?: string | undefined } | undefined
    )?.login
    return (
      login !== 'cursor[bot]' &&
      body.startsWith(`${input.capability.trigger}\n`) &&
      body.includes(`PR_CARE_REQUEST head=${input.headSha}`) &&
      body.includes(`base=${input.baseSha}`) &&
      body.includes(`mergeBase=${input.mergeBaseSha}`)
    )
  })
  if (requested) {
    return 'requested'
  }
  const ambiguousTrigger = comments.some(comment => {
    const body =
      typeof comment['body'] === 'string' ? comment['body'].trim() : ''
    const login = (
      comment['user'] as { login?: string | undefined } | undefined
    )?.login
    return login !== 'cursor[bot]' && body === input.capability.trigger
  })
  if (ambiguousTrigger) {
    return 'ambiguous'
  }
  return 'unknown'
}

export async function verifyCurrentBotRevision(
  input: CursorRequestInput,
  gh: GhRunner,
): Promise<'current' | 'stale' | undefined> {
  const pull = (await ghRestJson(
    `repos/${input.repo}/pulls/${input.pr}`,
    '.',
    gh,
  )) as
    | {
        base?: { sha?: string | undefined } | undefined
        draft?: boolean | undefined
        head?: { sha?: string | undefined } | undefined
        state?: string | undefined
      }
    | undefined
  if (!pull) {
    return undefined
  }
  if (
    pull.state !== 'open' ||
    pull.draft === true ||
    pull.base?.sha !== input.baseSha ||
    pull.head?.sha !== input.headSha
  ) {
    return 'stale'
  }
  const mergeBase = await ghRestJson(
    `repos/${input.repo}/compare/${input.baseSha}...${input.headSha}`,
    '.merge_base_commit.sha',
    gh,
  )
  if (typeof mergeBase !== 'string') {
    return undefined
  }
  return mergeBase === input.mergeBaseSha ? 'current' : 'stale'
}

export async function requestCursorReview(
  input: CursorRequestInput,
  gh: GhRunner = runGh,
): Promise<BotRequest> {
  const lockId = crypto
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
  const lockPath = path.join(
    getKeelCacacheDir(),
    'keel-pr-care-locks',
    `${lockId}.lock`,
  )
  let release: (() => void) | undefined
  try {
    release = await processLock.acquire(lockPath, {
      retries: 0,
      staleMs: 10 * 60 * 1000,
    })
  } catch {
    const busy = await safeGet(requestKey(input))
    if (busy) {
      try {
        const receipt: unknown = JSON.parse(busy.data.toString('utf8'))
        if (isBotRequestReceipt(receipt, input)) {
          return receipt.baseSha !== input.baseSha ||
            receipt.mergeBaseSha !== input.mergeBaseSha
            ? { ...receipt, state: 'stale' }
            : receipt
        }
      } catch {
        /* Return unknown below. */
      }
    }
    return {
      baseSha: input.baseSha,
      headSha: input.headSha,
      mergeBaseSha: input.mergeBaseSha,
      observedAt: Date.now(),
      pr: input.pr,
      state: 'unknown',
    }
  }
  try {
    return await requestCursorReviewLocked(input, gh)
  } finally {
    release()
  }
}

async function requestCursorReviewLocked(
  input: CursorRequestInput,
  gh: GhRunner,
): Promise<BotRequest> {
  const key = requestKey(input)
  const prior = await readSavedBotRequest(key, input, gh)
  if (prior) {
    return prior
  }
  return createBotRequest(key, input, gh)
}

async function createBotRequest(
  key: string,
  input: CursorRequestInput,
  gh: GhRunner,
): Promise<BotRequest> {
  const state = await readCurrentBotEvidence(input, gh)
  const base: BotRequest = {
    baseSha: input.baseSha,
    headSha: input.headSha,
    mergeBaseSha: input.mergeBaseSha,
    observedAt: Date.now(),
    pr: input.pr,
    state: state === undefined || state === 'ambiguous' ? 'unknown' : state,
    ...(state === 'ambiguous'
      ? {
          limitation:
            'An unmarked @cursor review comment has unknown head scope.',
        }
      : {}),
  }
  if (state === undefined || state === 'ambiguous') {
    return base
  }
  if (state !== 'unknown') {
    await put(key, JSON.stringify(base))
    return base
  }
  if (!canRequestCursorReview(input) || input.dryRun) {
    return base
  }
  return postCursorReviewRequest(key, base, input, gh)
}

export function canRequestCursorReview(input: CursorRequestInput): boolean {
  return (
    input.capability.state === 'supported' &&
    input.capability.authorization === 'supported' &&
    Boolean(input.capability.trigger) &&
    input.capability.evidence.length > 0
  )
}

async function postCursorReviewRequest(
  key: string,
  base: BotRequest,
  input: CursorRequestInput,
  gh: GhRunner,
): Promise<BotRequest> {
  const reserved: BotRequest = { ...base, state: 'requested' }
  await put(key, JSON.stringify(reserved))
  const revision = await verifyCurrentBotRevision(input, gh)
  if (revision !== 'current') {
    if (revision === 'stale') {
      const stale: BotRequest = {
        ...reserved,
        state: 'stale',
        observedAt: Date.now(),
      }
      await put(key, JSON.stringify(stale))
      return stale
    }
    await remove(key).catch(() => undefined)
    return { ...base, state: 'unknown' }
  }
  const result = await gh([
    'api',
    `repos/${input.repo}/issues/${input.pr}/comments`,
    '-f',
    `body=${input.capability.trigger}\n\n<!-- PR_CARE_REQUEST head=${input.headSha} base=${input.baseSha} mergeBase=${input.mergeBaseSha} -->`,
  ])
  if (result.exitCode !== 0) {
    const reconciled = await readCurrentBotEvidence(input, gh)
    const uncertain: BotRequest = {
      ...reserved,
      state:
        reconciled === undefined || reconciled === 'ambiguous'
          ? 'unknown'
          : reconciled,
      observedAt: Date.now(),
    }
    await put(key, JSON.stringify(uncertain))
    return uncertain
  }
  const reconciled = await readCurrentBotEvidence(input, gh)
  let triggerCommentId: number | undefined
  try {
    const response = JSON.parse(result.stdout) as { id?: unknown | undefined }
    if (typeof response.id === 'number') {
      triggerCommentId = response.id
    }
  } catch {
    /* GitHub can acknowledge an empty response. */
  }
  const updated: BotRequest = {
    ...reserved,
    state:
      reconciled === undefined ||
      reconciled === 'unknown' ||
      reconciled === 'ambiguous'
        ? 'requested'
        : reconciled,
    observedAt: Date.now(),
    ...(triggerCommentId === undefined ? {} : { triggerCommentId }),
  }
  await put(key, JSON.stringify(updated))
  return updated
}

async function readSavedBotRequest(
  key: string,
  input: CursorRequestInput,
  gh: GhRunner,
): Promise<BotRequest | undefined> {
  const saved = await safeGet(key)
  if (!saved) {
    return undefined
  }
  let value: unknown
  try {
    value = JSON.parse(saved.data.toString('utf8'))
  } catch {
    value = undefined
  }
  if (!isBotRequestReceipt(value, input)) {
    await remove(key).catch(() => undefined)
    return undefined
  }
  return reconcileSavedBotRequest(key, value, input, gh)
}

async function reconcileSavedBotRequest(
  key: string,
  receipt: BotRequest,
  input: CursorRequestInput,
  gh: GhRunner,
): Promise<BotRequest | undefined> {
  if (
    receipt.headSha !== input.headSha ||
    receipt.baseSha !== input.baseSha ||
    receipt.mergeBaseSha !== input.mergeBaseSha
  ) {
    const stale: BotRequest = {
      ...receipt,
      state: 'stale',
      observedAt: Date.now(),
    }
    await put(key, JSON.stringify(stale))
    return stale
  }
  if (receipt.state === 'stale') {
    return receipt
  }
  if (
    receipt.state === 'completed' ||
    receipt.state === 'requested' ||
    receipt.state === 'running' ||
    receipt.state === 'unknown'
  ) {
    return refreshSavedBotRequest(key, receipt, input, gh)
  }
  return undefined
}

async function refreshSavedBotRequest(
  key: string,
  receipt: BotRequest,
  input: CursorRequestInput,
  gh: GhRunner,
): Promise<BotRequest> {
  const state = await readCurrentBotEvidence(input, gh)
  if (state === undefined) {
    return {
      ...receipt,
      limitation:
        'Live GitHub evidence is unavailable; the receipt is retained.',
    }
  }
  if (state === 'ambiguous') {
    return {
      ...receipt,
      limitation: 'An unmarked @cursor review comment has unknown head scope.',
    }
  }
  if (state === 'unknown') {
    return {
      ...receipt,
      limitation:
        'Live evidence did not confirm a current bot run; the receipt is retained.',
    }
  }
  const updated = { ...receipt, state, observedAt: Date.now() }
  await put(key, JSON.stringify(updated))
  return updated
}
