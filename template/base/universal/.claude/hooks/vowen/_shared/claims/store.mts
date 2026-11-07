import crypto from 'node:crypto'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { sortedStrings } from '../sorted-by.mts'

import { claimActorKey } from './model.mts'
import {
  parseClaimActor,
  parseClaimJson,
  parseLegacyAdoptions,
  parseLegacyFingerprints,
  parseLegacyReconciliations,
  recordValue,
} from './schema.mts'
import {
  legacyFingerprintDigest,
  planLegacyClaimReconciliation,
} from './legacy-reconciliation.mts'
import type {
  LegacyClaimReconciliation,
  LegacyClaimReconciliationConfig,
  LegacyClaimReconciliationResult,
} from './legacy-reconciliation.mts'
import { planLegacyClaimAdoption } from './legacy-adoption.mts'
import type {
  LegacyClaimAdoption,
  LegacyClaimAdoptionConfig,
  LegacyClaimAdoptionResult,
} from './legacy-adoption.mts'
import {
  claimSnapshotPath,
  ClaimStoreError,
  claimStoreFailure,
  inspectClaimDirectory,
  readClaimBytes,
  withClaimStoreLock,
  writeClaimSnapshot,
} from './storage.mts'

import type { ActorClaims } from './model.mts'

interface ClaimSnapshot {
  readonly schemaVersion: 1
  readonly actors: readonly ActorClaims[]
  readonly legacyFingerprints: Readonly<Record<string, string>>
  readonly legacyAdoptions: readonly LegacyClaimAdoption[]
  readonly legacyReconciliations: readonly LegacyClaimReconciliation[]
}

interface LegacyClaims {
  readonly actors: readonly ActorClaims[]
  readonly fingerprints: Readonly<Record<string, string>>
}

function readLegacyClaims(root: string): LegacyClaims {
  if (!inspectClaimDirectory(root)) {
    return { actors: [], fingerprints: {} }
  }
  const names = sortedStrings(
    readdirSync(root).filter(
      name => name.endsWith('.json') && name !== 'snapshot.json',
    ),
  )
  const actors: ActorClaims[] = []
  const fingerprints: Record<string, string> = {}
  for (let i = 0, { length } = names; i < length; i += 1) {
    const name = names[i]!
    const file = path.join(root, name)
    if (!/^[0-9a-f]{16}\.json$/.test(name)) {
      claimStoreFailure(
        'CLAIM_STORE_SCHEMA',
        file,
        'an unknown legacy record filename',
      )
    }
    const bytes = readClaimBytes(file)
    if (!bytes) {
      claimStoreFailure(
        'CLAIM_STORE_DRIFT',
        file,
        'a legacy record removed during inspection',
      )
    }
    const actor = parseClaimActor(parseClaimJson(bytes, file), file, {
      legacy: true,
    })
    if (`${actor.actorId}.json` !== name) {
      claimStoreFailure(
        'CLAIM_STORE_SCHEMA',
        file,
        'a substituted legacy actor ID',
      )
    }
    actors.push(actor)
    fingerprints[name] = crypto.createHash('sha256').update(bytes).digest('hex')
  }
  return { actors, fingerprints }
}

function assertLegacyFingerprints(
  root: string,
  expected: unknown,
  actual: Readonly<Record<string, string>>,
): void {
  const fingerprints = recordValue(expected)
  const names = sortedStrings(Object.keys(actual))
  if (
    !fingerprints ||
    Object.keys(fingerprints).length !== names.length ||
    names.some(name => fingerprints[name] !== actual[name])
  ) {
    throw new ClaimStoreError(
      'CLAIM_STORE_DRIFT',
      root,
      'legacy claim files changed after snapshot migration',
      'reload old MCP processes, reconcile legacy reservations with the snapshot, then retry; do not delete either store to bypass this check',
    )
  }
}

function readClaimSnapshot(
  root: string,
  options?: { allowLegacyDrift?: boolean | undefined } | undefined,
): ClaimSnapshot {
  const opts = { __proto__: null, ...options }
  const legacy = readLegacyClaims(root)
  const file = claimSnapshotPath(root)
  const bytes = inspectClaimDirectory(root) ? readClaimBytes(file) : undefined
  if (!bytes) {
    return {
      schemaVersion: 1,
      actors: legacy.actors,
      legacyFingerprints: legacy.fingerprints,
      legacyAdoptions: [],
      legacyReconciliations: [],
    }
  }
  const snapshot = recordValue(parseClaimJson(bytes, file))
  if (
    !snapshot ||
    snapshot['schemaVersion'] !== 1 ||
    !Array.isArray(snapshot['actors'])
  ) {
    return claimStoreFailure(
      'CLAIM_STORE_SCHEMA',
      file,
      'an unsupported snapshot schema',
    )
  }
  const fingerprints = parseLegacyFingerprints(
    snapshot['legacyFingerprints'],
    file,
  )
  if (!opts.allowLegacyDrift) {
    assertLegacyFingerprints(root, fingerprints, legacy.fingerprints)
  }
  const actors = snapshot['actors'].map(actor => parseClaimActor(actor, file))
  if (new Set(actors.map(claimActorKey)).size !== actors.length) {
    claimStoreFailure('CLAIM_STORE_SCHEMA', file, 'duplicate actor records')
  }
  return {
    schemaVersion: 1,
    actors,
    legacyFingerprints: fingerprints,
    legacyAdoptions: parseLegacyAdoptions(snapshot['legacyAdoptions'], file),
    legacyReconciliations: parseLegacyReconciliations(
      snapshot['legacyReconciliations'],
      file,
    ),
  }
}

export function reconcileLegacyClaims(
  root: string,
  config: LegacyClaimReconciliationConfig,
): LegacyClaimReconciliationResult {
  return withClaimStoreLock(root, () => {
    const snapshot = readClaimSnapshot(root, { allowLegacyDrift: true })
    const legacy = readLegacyClaims(root)
    const plan = planLegacyClaimReconciliation(root, snapshot, legacy, config)
    if (config.apply) {
      const current = readLegacyClaims(root)
      if (
        legacyFingerprintDigest(current.fingerprints) !==
        plan.result.legacyFingerprint
      ) {
        claimStoreFailure(
          'CLAIM_STORE_DRIFT',
          root,
          'legacy writers changed records during reconciliation',
        )
      }
      writeClaimSnapshot(root, {
        ...snapshot,
        actors: plan.actors,
        legacyFingerprints: current.fingerprints,
        legacyReconciliations: [
          ...snapshot.legacyReconciliations,
          plan.receipt,
        ],
      } satisfies ClaimSnapshot)
    }
    return plan.result
  })
}

export function adoptLegacyClaims(
  root: string,
  config: LegacyClaimAdoptionConfig,
): LegacyClaimAdoptionResult {
  return withClaimStoreLock(root, () => {
    const snapshot = readClaimSnapshot(root)
    const plan = planLegacyClaimAdoption(
      root,
      snapshot.actors,
      snapshot.legacyFingerprints,
      config,
    )
    if (config.apply) {
      const legacy = readLegacyClaims(root)
      assertLegacyFingerprints(
        root,
        snapshot.legacyFingerprints,
        legacy.fingerprints,
      )
      writeClaimSnapshot(root, {
        ...snapshot,
        actors: plan.actors,
        legacyAdoptions: [...snapshot.legacyAdoptions, plan.receipt],
      } satisfies ClaimSnapshot)
    }
    return {
      __proto__: null,
      applied: Boolean(config.apply),
      receipt: plan.receipt,
    }
  })
}

export function listActorClaims(root: string): ActorClaims[] {
  return [...readClaimSnapshot(root).actors].filter(
    actor => actor.claims.length > 0,
  )
}

export function mutateClaimStore<T>(
  root: string,
  callback: (actors: Map<string, ActorClaims>) => T,
): T {
  return withClaimStoreLock(root, () => {
    const snapshot = readClaimSnapshot(root)
    const legacyActors = new Map(
      snapshot.actors
        .filter(actor => actor.identityKind === 'legacy')
        .map(actor => [claimActorKey(actor), JSON.stringify(actor)]),
    )
    const actors = new Map(
      snapshot.actors.map(actor => [claimActorKey(actor), actor]),
    )
    const result = callback(actors)
    if (
      result &&
      (typeof result === 'object' || typeof result === 'function') &&
      typeof Reflect.get(result, 'then') === 'function'
    ) {
      claimStoreFailure(
        'CLAIM_STORE_ASYNC',
        root,
        'an asynchronous transaction callback',
      )
    }
    const next: ActorClaims[] = []
    for (const [key, actor] of actors) {
      const parsed = parseClaimActor(actor, root)
      if (key !== claimActorKey(parsed)) {
        claimStoreFailure(
          'CLAIM_STORE_SCHEMA',
          root,
          'an actor stored under a different identity',
        )
      }
      if (parsed.claims.length > 0) {
        next.push(parsed)
      }
    }
    for (const [key, serialized] of legacyActors) {
      if (JSON.stringify(actors.get(key)) !== serialized) {
        claimStoreFailure(
          'CLAIM_STORE_LEGACY',
          root,
          'an attempted legacy identity mutation',
        )
      }
    }
    const currentLegacy = readLegacyClaims(root)
    assertLegacyFingerprints(
      root,
      snapshot.legacyFingerprints,
      currentLegacy.fingerprints,
    )
    writeClaimSnapshot(root, {
      ...snapshot,
      actors: next,
    } satisfies ClaimSnapshot)
    return result
  })
}
