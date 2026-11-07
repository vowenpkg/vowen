import { safeGet } from '@fleet/lib-stable/cacache/read'
import { put } from '@fleet/lib-stable/cacache/write'

import { capacityIdentityKey } from './capacity.mts'
import { validCapacityMeasurement } from './budget.mts'

import type { CapacityIdentity, CapacityMeasurement } from './capacity.mts'

export const CAPACITY_REFERENCE_TTL_MS = 7 * 24 * 60 * 60 * 1000

export async function loadCapacityReference(config: {
  identity: CapacityIdentity
  now?: number | undefined
  ttlMs?: number | undefined
}): Promise<CapacityMeasurement | undefined> {
  try {
    const cached = await safeGet(
      `keel:test-capacity:${capacityIdentityKey(config.identity)}`,
    )
    if (!cached) {
      return undefined
    }
    const value: unknown = JSON.parse(cached.data.toString('utf8'))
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
}): Promise<boolean> {
  if (
    config.power.state !== 'ac' ||
    !validCapacityMeasurement(config.measurement)
  ) {
    return false
  }
  try {
    await put(
      `keel:test-capacity:${capacityIdentityKey(config.measurement.identity)}`,
      JSON.stringify(config.measurement),
    )
    return true
  } catch {
    return false
  }
}
