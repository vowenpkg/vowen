import path from 'node:path'
import { CLAIM_TTL_MS } from './model.mts'
import { claimStoreFailure } from './storage.mts'
import type { ActorClaims, PathClaim } from './model.mts'
import type { LegacyClaimAdoption } from './legacy-adoption.mts'
import type { LegacyClaimReconciliation } from './legacy-reconciliation.mts'

export function parseLegacyFingerprints(
  value: unknown,
  file: string,
): Readonly<Record<string, string>> {
  const record = recordValue(value)
  if (
    !record ||
    Object.entries(record).some(
      ([name, hash]) =>
        !/^[0-9a-f]{16}\.json$/.test(name) ||
        typeof hash !== 'string' ||
        !/^[0-9a-f]{64}$/.test(hash),
    )
  ) {
    return claimStoreFailure(
      'CLAIM_STORE_SCHEMA',
      file,
      'invalid legacy fingerprints',
    )
  }
  return record as Record<string, string>
}

export function parseLegacyReconciliations(
  value: unknown,
  file: string,
): LegacyClaimReconciliation[] {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value)) {
    return claimStoreFailure(
      'CLAIM_STORE_SCHEMA',
      file,
      'invalid reconciliation receipts',
    )
  }
  return value.map(item => {
    const row = recordValue(item)
    if (
      !row ||
      typeof row['actorId'] !== 'string' ||
      !/^[0-9a-f]{16}$/.test(row['actorId']) ||
      (row['harness'] !== 'claude' &&
        row['harness'] !== 'codex' &&
        row['harness'] !== 'opencode') ||
      !claimTimestamp(row['at']) ||
      typeof row['proof'] !== 'string' ||
      !Array.isArray(row['before']) ||
      !Array.isArray(row['observed']) ||
      typeof row['snapshotFingerprint'] !== 'string' ||
      !/^[0-9a-f]{64}$/.test(row['snapshotFingerprint']) ||
      typeof row['legacyFingerprint'] !== 'string' ||
      !/^[0-9a-f]{64}$/.test(row['legacyFingerprint'])
    ) {
      return claimStoreFailure(
        'CLAIM_STORE_SCHEMA',
        file,
        'an invalid reconciliation receipt',
      )
    }
    return {
      __proto__: null,
      actorId: row['actorId'],
      harness: row['harness'],
      at: row['at'],
      proof: row['proof'],
      before: row['before'].map(actor => parseClaimActor(actor, file)),
      observed: row['observed'].map(actor => parseClaimActor(actor, file)),
      snapshotFingerprint: row['snapshotFingerprint'],
      legacyFingerprint: row['legacyFingerprint'],
    }
  })
}

export function recordValue(
  value: unknown,
): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function claimTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function parseClaimPaths(value: unknown, location: string): PathClaim[] {
  if (!Array.isArray(value)) {
    return claimStoreFailure(
      'CLAIM_STORE_SCHEMA',
      location,
      'invalid claim paths',
    )
  }
  return value.map(item => {
    const claim = recordValue(item)
    if (
      !claim ||
      !claimTimestamp(claim['at']) ||
      typeof claim['note'] !== 'string' ||
      typeof claim['path'] !== 'string' ||
      !path.isAbsolute(claim['path'])
    ) {
      return claimStoreFailure(
        'CLAIM_STORE_SCHEMA',
        location,
        'an invalid path reservation',
      )
    }
    return {
      __proto__: null,
      at: claim['at'],
      note: claim['note'],
      path: path.resolve(claim['path']),
    }
  })
}

function parseClaimIdentity(
  actor: Record<string, unknown>,
  location: string,
  config: { legacy?: boolean | undefined },
): Pick<ActorClaims, 'harness' | 'identityKind' | 'leaseExpiresAt'> {
  const opts = { __proto__: null, ...config }
  const identityKind = opts.legacy ? 'legacy' : actor['identityKind']
  const harness = actor['harness']
  const updatedAt = actor['updatedAt'] as number
  const leaseExpiresAt = opts.legacy
    ? updatedAt + CLAIM_TTL_MS
    : actor['leaseExpiresAt']
  if (
    (identityKind !== 'legacy' && identityKind !== 'session') ||
    !claimTimestamp(leaseExpiresAt) ||
    leaseExpiresAt > updatedAt + CLAIM_TTL_MS ||
    (identityKind === 'session' &&
      harness !== 'claude' &&
      harness !== 'codex' &&
      harness !== 'opencode')
  ) {
    return claimStoreFailure(
      'CLAIM_STORE_SCHEMA',
      location,
      'an invalid session lease',
    )
  }
  return {
    ...(identityKind === 'session'
      ? { harness: harness as ActorClaims['harness'] }
      : {}),
    identityKind,
    leaseExpiresAt,
  }
}

export function parseClaimActor(
  value: unknown,
  location: string,
  options: { legacy?: boolean | undefined } = {},
): ActorClaims {
  const actor = recordValue(value)
  if (
    !actor ||
    typeof actor['actorId'] !== 'string' ||
    !/^[0-9a-f]{16}$/.test(actor['actorId']) ||
    !claimTimestamp(actor['updatedAt']) ||
    (actor['label'] !== undefined && typeof actor['label'] !== 'string')
  ) {
    return claimStoreFailure(
      'CLAIM_STORE_SCHEMA',
      location,
      'an invalid actor record',
    )
  }
  const identity = parseClaimIdentity(actor, location, options)
  return {
    ...identity,
    actorId: actor['actorId'],
    claims: parseClaimPaths(actor['claims'], location),
    label:
      identity.identityKind === 'legacy' ? 'unknown/legacy' : actor['label'],
    updatedAt: actor['updatedAt'],
  }
}

export function parseClaimJson(bytes: Buffer, file: string): unknown {
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown
  } catch {
    return claimStoreFailure('CLAIM_STORE_SCHEMA', file, 'malformed JSON')
  }
}

export function parseLegacyAdoptions(
  value: unknown,
  file: string,
): LegacyClaimAdoption[] {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value)) {
    return claimStoreFailure(
      'CLAIM_STORE_SCHEMA',
      file,
      'invalid adoption receipts',
    )
  }
  return value.map(item => {
    const receipt = recordValue(item)
    if (
      !receipt ||
      !claimTimestamp(receipt['at']) ||
      typeof receipt['proof'] !== 'string' ||
      typeof receipt['sourceFingerprint'] !== 'string' ||
      !/^[0-9a-f]{64}$/.test(receipt['sourceFingerprint']) ||
      typeof receipt['fromActorId'] !== 'string' ||
      !/^[0-9a-f]{16}$/.test(receipt['fromActorId']) ||
      typeof receipt['toActorId'] !== 'string' ||
      !/^[0-9a-f]{16}$/.test(receipt['toActorId']) ||
      (receipt['toHarness'] !== 'claude' &&
        receipt['toHarness'] !== 'codex' &&
        receipt['toHarness'] !== 'opencode')
    ) {
      return claimStoreFailure(
        'CLAIM_STORE_SCHEMA',
        file,
        'an invalid adoption receipt',
      )
    }
    return {
      __proto__: null,
      at: receipt['at'],
      claims: parseClaimPaths(receipt['claims'], file),
      fromActorId: receipt['fromActorId'],
      proof: receipt['proof'],
      sourceFingerprint: receipt['sourceFingerprint'],
      toActorId: receipt['toActorId'],
      toHarness: receipt['toHarness'],
    }
  })
}
