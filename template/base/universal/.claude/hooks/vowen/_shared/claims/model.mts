import path from 'node:path'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import type { CoordinationHarness } from '../../../../../scripts/vowen/coordination/identity.mts'

export const CLAIM_TTL_MS = 4 * 60 * 60 * 1000

export interface PathClaim {
  readonly at: number
  readonly note: string
  readonly path: string
}

export interface ActorClaims {
  readonly actorId: string
  readonly claims: readonly PathClaim[]
  readonly harness?: CoordinationHarness | undefined
  readonly identityKind: 'legacy' | 'session'
  readonly label?: string | undefined
  readonly leaseExpiresAt: number
  readonly updatedAt: number
}

export type ClaimState = 'abandoned' | 'held-by-peer' | 'held-by-self' | 'free'

export interface ClaimOwner {
  readonly actorId: string
  readonly claim: PathClaim
  readonly label: string | undefined
  readonly state: ClaimState
}

export interface ClaimStateConfig {
  readonly now: number
  readonly selfActorId: string | undefined
}

export interface ClaimEdit {
  readonly actorId: string
  readonly harness: CoordinationHarness
  readonly label?: string | undefined
  readonly note?: string | undefined
  readonly now?: number | undefined
  readonly paths: readonly string[]
}

export interface HandoffResult {
  readonly from: ActorClaims | undefined
  readonly moved: readonly string[]
  readonly to: ActorClaims
}

export function claimActorKey(actor: ActorClaims): string {
  return actor.identityKind === 'legacy'
    ? `legacy:${actor.actorId}`
    : actor.actorId
}

export function claimState(
  claims: ActorClaims,
  config: ClaimStateConfig,
): ClaimState {
  if (config.now >= claims.leaseExpiresAt) {
    return 'abandoned'
  }
  return claims.identityKind === 'session' &&
    config.selfActorId === claims.actorId
    ? 'held-by-self'
    : 'held-by-peer'
}

export function claimCovers(claimed: string, target: string): boolean {
  const owned = path.resolve(claimed)
  const candidate = path.resolve(target)
  const relative = normalizePath(path.relative(owned, candidate))
  return (
    relative === '' ||
    (!path.isAbsolute(relative) &&
      relative !== '..' &&
      !relative.startsWith('../'))
  )
}

export function claimOverlaps(left: string, right: string): boolean {
  return claimCovers(left, right) || claimCovers(right, left)
}

export function claimConflicts(
  all: readonly ActorClaims[],
  target: string,
  config: ClaimStateConfig,
): ClaimOwner[] {
  const conflicts: ClaimOwner[] = []
  for (const actor of all) {
    const state = claimState(actor, config)
    if (state !== 'held-by-peer') {
      continue
    }
    for (const claim of actor.claims) {
      if (claimOverlaps(claim.path, target)) {
        conflicts.push({
          actorId: actor.actorId,
          claim,
          label:
            actor.identityKind === 'legacy' ? 'unknown/legacy' : actor.label,
          state,
        })
      }
    }
  }
  return conflicts
}

export function ownerOf(
  all: readonly ActorClaims[],
  target: string,
  config: ClaimStateConfig,
): ClaimOwner | undefined {
  const conflict = claimConflicts(all, target, config)[0]
  if (conflict) {
    return conflict
  }
  let abandoned: ClaimOwner | undefined
  for (const actor of all) {
    for (const claim of actor.claims) {
      if (!claimCovers(claim.path, target)) {
        continue
      }
      const owner: ClaimOwner = {
        actorId: actor.actorId,
        claim,
        label: actor.identityKind === 'legacy' ? 'unknown/legacy' : actor.label,
        state: claimState(actor, config),
      }
      if (owner.state === 'held-by-self') {
        return owner
      }
      abandoned ??= owner
    }
  }
  return abandoned
}

export function addClaims(
  existing: ActorClaims | undefined,
  edit: ClaimEdit,
): ActorClaims {
  const now = edit.now ?? Date.now()
  const kept = (
    existing?.identityKind === 'session' && existing.leaseExpiresAt > now
      ? existing.claims
      : []
  ).filter(
    claim => !edit.paths.some(target => path.resolve(target) === claim.path),
  )
  return {
    actorId: edit.actorId,
    claims: [
      ...kept,
      ...edit.paths.map(target => ({
        __proto__: null,
        at: now,
        note: edit.note ?? '',
        path: path.resolve(target),
      })),
    ],
    harness: edit.harness,
    identityKind: 'session',
    label: edit.label ?? existing?.label,
    leaseExpiresAt: now + CLAIM_TTL_MS,
    updatedAt: now,
  }
}

export function removeClaims(
  existing: ActorClaims | undefined,
  paths: readonly string[],
  now: number = Date.now(),
): ActorClaims | undefined {
  if (!existing) {
    return undefined
  }
  return {
    ...existing,
    claims: existing.claims.filter(
      claim => !paths.some(target => path.resolve(target) === claim.path),
    ),
    updatedAt: now,
  }
}

export function handoffClaims(
  from: ActorClaims | undefined,
  to: ActorClaims | undefined,
  config: {
    readonly harness: CoordinationHarness
    readonly note?: string | undefined
    readonly now?: number | undefined
    readonly paths: readonly string[]
    readonly toActorId: string
  },
): HandoffResult {
  const now = config.now ?? Date.now()
  if (from?.actorId === config.toActorId) {
    throw new Error('Cannot hand a claim to the same actor.')
  }
  const held = new Set(
    from?.identityKind === 'session' && from.leaseExpiresAt > now
      ? from.claims.map(claim => claim.path)
      : [],
  )
  const moved = [
    ...new Set(config.paths.map(target => path.resolve(target))),
  ].filter(target => held.has(target))
  return {
    from: removeClaims(from, moved, now),
    moved,
    to: addClaims(to, {
      actorId: config.toActorId,
      harness: config.harness,
      note: config.note,
      now,
      paths: moved,
    }),
  }
}
