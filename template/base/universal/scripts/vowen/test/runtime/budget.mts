import { capacityIdentityKey } from './capacity.mts'

import type { CapacityMeasurement } from './capacity.mts'

export const MAX_CAPACITY_TIMEOUT_MS = 2 ** 31 - 1

export type CapacityBudgetReason =
  | 'ci'
  | 'ac'
  | 'unknown-power'
  | 'critical-battery'
  | 'uncalibrated'
  | 'incompatible-calibration'
  | 'measured-battery'

export interface CapacityBudget {
  refused: boolean
  baseMs: number
  effectiveMs: number
  multiplier: number
  reason: CapacityBudgetReason
}

function capacityRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' ? { ...value } : undefined
}

function positiveCapacityValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function validCapacityIdentity(value: unknown): boolean {
  const identity = capacityRecord(value)
  if (!identity) {
    return false
  }
  const strings = [
    identity['hardware'],
    identity['runtime'],
    identity['workload'],
  ]
  return (
    strings.every(item => typeof item === 'string' && item.length > 0) &&
    positiveCapacityValue(identity['workers']) &&
    Number.isSafeInteger(identity['workers'])
  )
}

function validCapacitySamples(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 5 &&
    value.every(positiveCapacityValue)
  )
}

export function validCapacityMeasurement(
  value: unknown,
): value is CapacityMeasurement {
  const record = capacityRecord(value)
  if (!record || !validCapacityIdentity(record['identity'])) {
    return false
  }
  const { serial, parallel, measuredAt, sampleMs } = record
  return (
    validCapacitySamples(serial) &&
    validCapacitySamples(parallel) &&
    serial.length === parallel.length &&
    typeof measuredAt === 'number' &&
    Number.isFinite(measuredAt) &&
    measuredAt >= 0 &&
    positiveCapacityValue(sampleMs) &&
    sampleMs <= 250
  )
}

function criticalCapacityBattery(percent: number | undefined): boolean {
  return (
    typeof percent === 'number' &&
    Number.isFinite(percent) &&
    percent >= 0 &&
    percent <= 4
  )
}

function compatibleCapacityMeasurements(
  reference: CapacityMeasurement,
  current: CapacityMeasurement,
): boolean {
  return (
    validCapacityMeasurement(reference) &&
    validCapacityMeasurement(current) &&
    capacityIdentityKey(reference.identity) ===
      capacityIdentityKey(current.identity) &&
    reference.sampleMs === current.sampleMs
  )
}

function medianCapacity(values: readonly number[]): number {
  const sorted = values.toSorted((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2
}

export function resolveCapacityBudget(config: {
  baseMs: number
  isCI: boolean
  power: {
    state: 'ac' | 'battery' | 'unknown'
    batteryPercent?: number | undefined
  }
  reference?: CapacityMeasurement | undefined
  current?: CapacityMeasurement | undefined
}): CapacityBudget {
  if (
    !Number.isFinite(config.baseMs) ||
    config.baseMs <= 0 ||
    config.baseMs > MAX_CAPACITY_TIMEOUT_MS
  ) {
    throw new RangeError(
      'Invalid capacity budget; expected a positive timeout within the Node timer range.',
    )
  }
  const result: CapacityBudget = {
    refused: false,
    baseMs: config.baseMs,
    effectiveMs: config.baseMs,
    multiplier: 1,
    reason: 'uncalibrated',
  }
  if (config.isCI) {
    return { ...result, reason: 'ci' }
  }
  if (config.power.state === 'ac') {
    return { ...result, reason: 'ac' }
  }
  if (config.power.state !== 'battery') {
    return { ...result, reason: 'unknown-power' }
  }
  const percent = config.power.batteryPercent
  if (criticalCapacityBattery(percent)) {
    return { ...result, refused: true, reason: 'critical-battery' }
  }
  const { reference, current } = config
  if (!reference || !current) {
    return result
  }
  if (!compatibleCapacityMeasurements(reference, current)) {
    return { ...result, reason: 'incompatible-calibration' }
  }
  const multiplier = Math.max(
    1,
    medianCapacity(reference.serial) / medianCapacity(current.serial),
    medianCapacity(reference.parallel) / medianCapacity(current.parallel),
  )
  const effectiveMs = Math.ceil(config.baseMs * multiplier)
  if (
    !Number.isSafeInteger(effectiveMs) ||
    effectiveMs > MAX_CAPACITY_TIMEOUT_MS
  ) {
    return { ...result, reason: 'incompatible-calibration' }
  }
  return { ...result, multiplier, effectiveMs, reason: 'measured-battery' }
}
