import crypto from 'node:crypto'
import { sortedStrings } from '../sorted-by.mts'
import { claimActorKey } from './model.mts'
import { ClaimStoreError } from './storage.mts'
import type { ActorClaims } from './model.mts'
import type { CoordinationHarness } from '../../../../../../../.vowen/scripts/coordination/identity.mts'

export interface LegacyClaimReconciliation {
  readonly actorId: string
  readonly harness: CoordinationHarness
  readonly at: number
  readonly before: readonly ActorClaims[]
  readonly observed: readonly ActorClaims[]
  readonly proof: string
  readonly snapshotFingerprint: string
  readonly legacyFingerprint: string
}

export interface LegacyClaimReconciliationConfig {
  readonly actorId: string
  readonly harness: CoordinationHarness
  readonly actorIds: readonly string[]
  readonly apply?: boolean | undefined
  readonly expectedSnapshotFingerprint?: string | undefined
  readonly expectedLegacyFingerprint?: string | undefined
  readonly proof: string
  readonly writersQuiesced?: boolean | undefined
}

export interface LegacyClaimReconciliationResult {
  readonly applied: boolean
  readonly actorIds: readonly string[]
  readonly snapshotFingerprint: string
  readonly legacyFingerprint: string
  readonly retainedPaths: number
}

export function legacyFingerprintDigest(
  fingerprints: Readonly<Record<string, string>>,
): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify(
        sortedStrings(Object.keys(fingerprints)).map(name => [
          name,
          fingerprints[name],
        ]),
      ),
    )
    .digest('hex')
}

function refuseReconciliation(root: string, detail: string): never {
  throw new ClaimStoreError(
    'CLAIM_STORE_RECONCILIATION',
    root,
    detail,
    'quiesce legacy writers, preview the selected legacy actors, then apply with both preview fingerprints; proof text grants no authority',
  )
}

export function planLegacyClaimReconciliation(
  root: string,
  snapshot: {
    readonly actors: readonly ActorClaims[]
    readonly legacyFingerprints: Readonly<Record<string, string>>
  },
  observed: {
    readonly actors: readonly ActorClaims[]
    readonly fingerprints: Readonly<Record<string, string>>
  },
  config: LegacyClaimReconciliationConfig,
): {
  actors: readonly ActorClaims[]
  receipt: LegacyClaimReconciliation
  result: LegacyClaimReconciliationResult
} {
  validateReconciliationSelection(root, config)
  const snapshotFingerprint = crypto
    .createHash('sha256')
    .update(JSON.stringify(snapshot))
    .digest('hex')
  const legacyFingerprint = legacyFingerprintDigest(observed.fingerprints)
  if (
    config.apply &&
    (!config.writersQuiesced ||
      config.expectedSnapshotFingerprint !== snapshotFingerprint ||
      config.expectedLegacyFingerprint !== legacyFingerprint)
  ) {
    refuseReconciliation(
      root,
      'apply requires writer quiescence and both unchanged preview fingerprints',
    )
  }
  const names = new Set([
    ...Object.keys(snapshot.legacyFingerprints),
    ...Object.keys(observed.fingerprints),
  ])
  const changed = [...names].filter(
    name => snapshot.legacyFingerprints[name] !== observed.fingerprints[name],
  )
  if (
    !changed.length ||
    changed.some(name => !config.actorIds.includes(name.slice(0, -5)))
  ) {
    refuseReconciliation(
      root,
      'the selection must cover every changed legacy actor and include an actual change',
    )
  }
  const selected = new Set(config.actorIds)
  const before = snapshot.actors.filter(
    actor => actor.identityKind === 'legacy' && selected.has(actor.actorId),
  )
  const incoming = observed.actors.filter(actor => selected.has(actor.actorId))
  const next = new Map(
    snapshot.actors.map(actor => [claimActorKey(actor), actor]),
  )
  for (let i = 0, { length } = incoming; i < length; i += 1) {
    const actor = incoming[i]!
    const existing = next.get(claimActorKey(actor))
    const claims = new Map(
      [...(existing?.claims ?? []), ...actor.claims].map(claim => [
        JSON.stringify(claim),
        claim,
      ]),
    )
    next.set(claimActorKey(actor), {
      ...actor,
      claims: [...claims.values()],
      updatedAt: Math.max(actor.updatedAt, existing?.updatedAt ?? 0),
      leaseExpiresAt: Math.max(
        actor.leaseExpiresAt,
        existing?.leaseExpiresAt ?? 0,
      ),
    })
  }
  return {
    actors: [...next.values()],
    receipt: {
      actorId: config.actorId,
      harness: config.harness,
      at: Date.now(),
      before,
      observed: incoming,
      proof: config.proof.trim(),
      snapshotFingerprint,
      legacyFingerprint,
    },
    result: {
      applied: Boolean(config.apply),
      actorIds: [...selected],
      snapshotFingerprint,
      legacyFingerprint,
      retainedPaths: [...next.values()]
        .filter(
          actor =>
            actor.identityKind === 'legacy' && selected.has(actor.actorId),
        )
        .reduce((count, actor) => count + actor.claims.length, 0),
    },
  }
}

function validateReconciliationSelection(
  root: string,
  config: LegacyClaimReconciliationConfig,
): void {
  if (
    !/^[0-9a-f]{16}$/.test(config.actorId) ||
    !['claude', 'codex', 'opencode'].includes(config.harness) ||
    !config.actorIds.length ||
    config.actorIds.length > 100 ||
    config.actorIds.some(actor => !/^[0-9a-f]{16}$/.test(actor)) ||
    !config.proof.trim() ||
    Buffer.byteLength(config.proof, 'utf8') > 4096
  ) {
    refuseReconciliation(root, 'invalid actor selection or proof metadata')
  }
}
