import crypto from 'node:crypto'

import { safeGet } from '@fleet/lib-stable/cacache/read'
import { put, remove } from '@fleet/lib-stable/cacache/write'

import { ghRestJson, runGh } from './gh.mts'

import type { GhRunner } from './gh.mts'

export type CapabilityState = 'supported' | 'unsupported' | 'unknown'

export interface BotCapability {
  readonly authorization: CapabilityState
  readonly actor: string
  readonly automatic: CapabilityState
  readonly evidence: readonly string[]
  readonly observedAt: number
  readonly state: CapabilityState
  readonly trigger: string | null
}

export interface BotIdentity {
  readonly host: string
  readonly principal: string
  readonly repositoryId: number
}

const PREFIX = 'keel:pr-care:bot-capability:v1:'
const SUPPORTED_TTL = 24 * 60 * 60 * 1000
const UNSUPPORTED_TTL = 60 * 60 * 1000

function isCapability(value: unknown): value is BotCapability {
  if (!value || typeof value !== 'object') return false
  const capability = value as Partial<BotCapability>
  return (
    typeof capability.actor === 'string' &&
    ['supported', 'unsupported', 'unknown'].includes(
      String(capability.authorization),
    ) &&
    ['supported', 'unsupported', 'unknown'].includes(
      String(capability.state),
    ) &&
    ['supported', 'unsupported', 'unknown'].includes(
      String(capability.automatic),
    ) &&
    Array.isArray(capability.evidence) &&
    capability.evidence.every(item => typeof item === 'string') &&
    typeof capability.observedAt === 'number' &&
    Number.isFinite(capability.observedAt) &&
    (capability.trigger === null || typeof capability.trigger === 'string')
  )
}

export function botCapabilityKey(identity: BotIdentity, actor: string): string {
  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ ...identity, actor }))
    .digest('hex')
  return `${PREFIX}${hash}`
}

export async function readBotCapability(
  identity: BotIdentity,
  actor: string,
  now = Date.now(),
): Promise<BotCapability | undefined> {
  const entry = await safeGet(botCapabilityKey(identity, actor))
  if (!entry) return undefined
  try {
    const value: unknown = JSON.parse(entry.data.toString('utf8'))
    if (!isCapability(value))
      throw new TypeError('invalid capability cache entry')
    const ttl = value.state === 'supported' ? SUPPORTED_TTL : UNSUPPORTED_TTL
    if (
      value.actor !== actor ||
      !Number.isFinite(value.observedAt) ||
      now - value.observedAt >= ttl ||
      now < value.observedAt
    )
      throw new Error('stale')
    return value
  } catch {
    await remove(botCapabilityKey(identity, actor)).catch(() => undefined)
    return undefined
  }
}

export async function writeBotCapability(
  identity: BotIdentity,
  capability: BotCapability,
): Promise<void> {
  if (!isCapability(capability)) return
  if (capability.state === 'unknown') return
  await put(
    botCapabilityKey(identity, capability.actor),
    JSON.stringify(capability),
    { metadata: { observedAt: capability.observedAt } },
  )
}

export async function clearBotCapabilities(): Promise<void> {
  const { clear } = await import('@fleet/lib-stable/cacache/clear')
  await clear({ prefix: PREFIX })
}

export async function discoverCursorCapability(
  repo: string,
  identity: BotIdentity,
  pr: number,
  options: { gh?: GhRunner; refresh?: boolean; now?: number } = {},
): Promise<BotCapability> {
  const gh = options.gh ?? runGh
  const now = options.now ?? Date.now()
  const permission = await ghRestJson(
    `repos/${repo}/collaborators/${identity.principal}/permission`,
    '.permission',
    gh,
  )
  const authorization: CapabilityState = [
    'admin',
    'maintain',
    'write',
  ].includes(String(permission))
    ? 'supported'
    : permission === 'read' || permission === 'triage'
      ? 'unsupported'
      : 'unknown'
  if (!options.refresh) {
    const cached = await readBotCapability(identity, 'cursor[bot]', now)
    if (cached) return { ...cached, authorization }
  }
  const response = await gh([
    'api',
    '--paginate',
    '--slurp',
    `repos/${repo}/pulls/${pr}/reviews?per_page=100`,
  ])
  const evidence: string[] = []
  let state: CapabilityState = 'unknown'
  if (response.exitCode === 0) {
    try {
      const pages = JSON.parse(response.stdout) as unknown[]
      const reviews = pages.flatMap(page =>
        Array.isArray(page) ? page : [page],
      ) as Array<{ user?: { login?: string }; body?: string }>
      if (
        reviews.some(
          review =>
            review.user?.login === 'cursor[bot]' &&
            review.body?.includes('<!-- BUGBOT_REVIEW -->'),
        )
      ) {
        evidence.push('successful Cursor review contains the Bugbot marker')
        state = 'supported'
      } else {
        evidence.push(
          'no positive Cursor Bugbot evidence in this PR; support remains unknown',
        )
      }
    } catch {
      evidence.push(
        'GitHub review history could not be parsed; support remains unknown',
      )
    }
  } else {
    evidence.push(
      'GitHub review history unavailable; authorization or network state is unknown',
    )
  }
  if (state !== 'supported') {
    const recentPrs = await ghRestJson(
      `repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=10`,
      '.',
      gh,
    )
    if (Array.isArray(recentPrs)) {
      for (const row of recentPrs) {
        const recent = row as { head?: { sha?: unknown }; number?: unknown }
        if (typeof recent.head?.sha !== 'string') continue
        const checks = await gh([
          'api',
          '--paginate',
          '--slurp',
          `repos/${repo}/commits/${recent.head.sha}/check-runs?per_page=100`,
        ])
        if (checks.exitCode !== 0) continue
        try {
          const pages = JSON.parse(checks.stdout) as unknown[]
          const rows = pages.flatMap(page => {
            if (Array.isArray(page)) return page
            if (page && typeof page === 'object') {
              const checkRuns = (page as { check_runs?: unknown[] }).check_runs
              if (Array.isArray(checkRuns)) return checkRuns
            }
            return []
          }) as Array<{ app?: { slug?: string } }>
          if (rows.some(check => check.app?.slug === 'cursor')) {
            evidence.push(
              `Cursor GitHub App check evidence on PR #${String(recent.number ?? 'unknown')}`,
            )
            state = 'supported'
            break
          }
        } catch {
          continue
        }
      }
    }
  }
  const capability: BotCapability = {
    actor: 'cursor[bot]',
    authorization,
    automatic: 'unknown',
    evidence,
    observedAt: now,
    state,
    trigger: state === 'supported' ? '@cursor review' : null,
  }
  await writeBotCapability(identity, capability)
  return capability
}
