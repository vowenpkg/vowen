import { createTtlCache } from '../../cache/ttl/store.mts'
import { capacityIdentityKey } from './capacity.mts'
import { validCapacityMeasurement } from './budget.mts'

import type { CapacityIdentity, CapacityMeasurement } from './capacity.mts'

export const CAPACITY_REFERENCE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const capacityCache = createTtlCache({
  prefix: 'vowen:test-capacity',
  ttl: CAPACITY_REFERENCE_TTL_MS,
})

export interface CapacityReferenceCache {
  get<T>(key: string): Promise<T | undefined>
  set<T>(key: string, value: T): Promise<unknown>
}

export async function loadCapacityReference(config: {
  identity: CapacityIdentity
  cache?: CapacityReferenceCache | undefined
  now?: number | undefined
  ttlMs?: number | undefined
}): Promise<CapacityMeasurement | undefined> {
  try {
    const value: unknown = await (config.cache ?? capacityCache).get(
      capacityIdentityKey(config.identity),
    )
    if (!value) {
      return undefined
    }
    const now = config.now ?? Date.now()
    const ttlMs = config.ttlMs ?? CAPACITY_REFERENCE_TTL_MS
    if (
      !validCapacityMeasurement(value) ||
      !Number.isFinite(now) ||
      !Number.isFinite(ttlMs) ||
      ttlMs <= 0 ||
      value.measuredAt > now ||
      now - value.measuredAt > ttlMs ||
      capacityIdentityKey(value.identity) !==
        capacityIdentityKey(config.identity)
    ) {
      return undefined
    }
    return value
  } catch {
    return undefined
  }
}

export async function storeCapacityReference(config: {
  measurement: CapacityMeasurement
  power: { state: 'ac' | 'battery' | 'unknown' }
  cache?: CapacityReferenceCache | undefined
}): Promise<boolean> {
  if (
    config.power.state !== 'ac' ||
    !validCapacityMeasurement(config.measurement)
  ) {
    return false
  }
  try {
    await (config.cache ?? capacityCache).set(
      capacityIdentityKey(config.measurement.identity),
      config.measurement,
    )
    return true
  } catch {
    return false
  }
}
