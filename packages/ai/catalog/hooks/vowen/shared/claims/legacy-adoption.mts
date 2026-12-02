import path from 'node:path'

import { addClaims, claimActorKey, claimConflicts } from './model.mts'
import { ClaimStoreError } from './storage.mts'
import type { ActorClaims, PathClaim } from './model.mts'
import type { CoordinationHarness } from '../../../../../../../.vowen/scripts/coordination/identity.mts'

export interface LegacyClaimAdoption {
  readonly at: number
  readonly claims: readonly PathClaim[]
  readonly fromActorId: string
  readonly proof: string
  readonly sourceFingerprint: string
  readonly toActorId: string
  readonly toHarness: CoordinationHarness
}

export interface LegacyClaimAdoptionConfig {
  readonly actorId: string
  readonly apply?: boolean | undefined
  readonly expectedFingerprint?: string | undefined
  readonly harness: CoordinationHarness
  readonly legacyActorId: string
  readonly now?: number | undefined
  readonly paths: readonly string[]
  readonly proof: string
  readonly writersQuiesced?: boolean | undefined
}

export interface LegacyClaimAdoptionResult {
  readonly applied: boolean
  readonly receipt: LegacyClaimAdoption
}

function refuseAdoption(root: string, detail: string): never {
  throw new ClaimStoreError(
    'CLAIM_STORE_ADOPTION',
    root,
    detail,
    'confirm the prior owner handoff, quiesce old writers, then preview exact paths and apply with the returned fingerprint; proof text is audit metadata, not authorization',
  )
}

function validateAdoptionOptions(
  root: string,
  config: LegacyClaimAdoptionConfig,
): void {
  if (
    !/^[0-9a-f]{16}$/.test(config.actorId) ||
    !/^[0-9a-f]{16}$/.test(config.legacyActorId) ||
    !['claude', 'codex', 'opencode'].includes(config.harness) ||
    !config.proof.trim() ||
    Buffer.byteLength(config.proof, 'utf8') > 4096 ||
    !config.paths.length ||
    config.paths.length > 1000
  ) {
    refuseAdoption(
      root,
      'invalid native identity, proof metadata, or exact path selection',
    )
  }
  if (
    config.apply &&
    (!config.writersQuiesced || !config.expectedFingerprint)
  ) {
    refuseAdoption(
      root,
      'apply needs confirmed writer quiescence and the preview fingerprint',
    )
  }
}

export function planLegacyClaimAdoption(
  root: string,
  actors: readonly ActorClaims[],
  fingerprints: Readonly<Record<string, string>>,
  config: LegacyClaimAdoptionConfig,
): { actors: readonly ActorClaims[]; receipt: LegacyClaimAdoption } {
  validateAdoptionOptions(root, config)
  const now = config.now ?? Date.now()
  const sourceFingerprint = fingerprints[`${config.legacyActorId}.json`]
  if (
    !sourceFingerprint ||
    (config.expectedFingerprint !== undefined &&
      config.expectedFingerprint !== sourceFingerprint)
  ) {
    refuseAdoption(
      root,
      'the legacy source fingerprint does not match the preview',
    )
  }
  const source = actors.find(
    actor =>
      actor.identityKind === 'legacy' && actor.actorId === config.legacyActorId,
  )
  const paths = [...new Set(config.paths.map(target => path.resolve(target)))]
  const selected =
    source?.claims.filter(claim => paths.includes(claim.path)) ?? []
  if (
    !source ||
    new Set(selected.map(claim => claim.path)).size !== paths.length
  ) {
    refuseAdoption(
      root,
      'every selected path must exactly match an existing legacy reservation',
    )
  }
  const remaining = source.claims.filter(claim => !paths.includes(claim.path))
  const peers = actors.map(actor =>
    actor === source ? { ...source, claims: remaining } : actor,
  )
  for (let i = 0, { length } = paths; i < length; i += 1) {
    const target = paths[i]!
    if (
      claimConflicts(peers, target, { now, selfActorId: config.actorId }).length
    ) {
      refuseAdoption(
        root,
        'an unselected live reservation overlaps the selected paths',
      )
    }
  }
  const next = new Map(actors.map(actor => [claimActorKey(actor), actor]))
  next.set(claimActorKey(source), { ...source, claims: remaining })
  let recipient = next.get(config.actorId)
  for (const claim of selected) {
    recipient = addClaims(recipient, {
      actorId: config.actorId,
      harness: config.harness,
      note: claim.note,
      now,
      paths: [claim.path],
    })
  }
  next.set(config.actorId, recipient!)
  return {
    actors: [...next.values()],
    receipt: {
      at: now,
      claims: selected,
      fromActorId: source.actorId,
      proof: config.proof.trim(),
      sourceFingerprint,
      toActorId: config.actorId,
      toHarness: config.harness,
    },
  }
}
