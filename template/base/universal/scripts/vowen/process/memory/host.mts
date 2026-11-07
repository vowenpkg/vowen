import { readFileSync } from 'node:fs'
import os from 'node:os'
import process from 'node:process'

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { spawnTimeoutMs } from '../../../../.claude/hooks/vowen/_shared/spawn-timeout.mts'

export const GIB = 1024 ** 3

export const MINIMUM_HOST_HEADROOM_BYTES = 4 * GIB

export type HostMemoryPressure = 'normal' | 'warning' | 'critical' | 'unknown'

export interface HostMemorySensor {
  /**
   * 'context' sensors (swap accounting) report telemetry availability only —
   * they never gate the pressure warning path, which reads the kernel's own
   * pressure level. Default (undefined) is a pressure sensor.
   */
  readonly role?: 'context' | undefined
  readonly detail?: string | undefined
  readonly name: string
  readonly status: 'ok' | 'unavailable'
}

export interface HostMemorySnapshot {
  readonly headroomSource?:
    | 'available'
    | 'os-free'
    | 'reported-free-estimate'
    | undefined
  readonly occupiedSwapBytes?: number | undefined
  readonly physicalMemoryBytes?: number | undefined
  readonly platform: NodeJS.Platform
  readonly pressure: HostMemoryPressure
  readonly sampledAt: number
  readonly sensors: readonly HostMemorySensor[]
  readonly usableHeadroomBytes?: number | undefined
}

export interface HostMemoryEvaluation {
  readonly metric: 'headroom' | 'pressure' | 'telemetry'
  readonly state: 'blocked' | 'safe' | 'unknown'
}

export interface HostMemorySampleOptions {
  readonly timeoutMs?: number | undefined
}

function commandText(
  command: string,
  args: readonly string[],
  timeoutMs: number,
): string | undefined {
  try {
    const result = spawnSync(command, args, {
      encoding: 'utf8',
      timeout: spawnTimeoutMs(timeoutMs),
    })
    return result.status === 0 && typeof result.stdout === 'string'
      ? result.stdout
      : undefined
  } catch {
    return undefined
  }
}

function parseByteCount(value: string): number | undefined {
  // Capture decimal bytes and an optional KiB, MiB, or GiB suffix.
  const match = /^(\d+(?:\.\d+)?)([KMG])?$/u.exec(value.trim())
  if (!match) {
    return undefined
  }
  const scales: Readonly<Record<string, number>> = {
    G: GIB,
    K: 1024,
    M: 1024 ** 2,
  }
  const scale = scales[match[2] ?? ''] ?? 1
  return Number(match[1]) * scale
}

function parseDarwinPressure(value: string | undefined): HostMemoryPressure {
  if (value === undefined) {
    return 'unknown'
  }
  const level = Number(value.trim())
  if (level === 1) {
    return 'normal'
  }
  if (level === 2) {
    return 'warning'
  }
  if (level >= 4) {
    return 'critical'
  }
  return 'unknown'
}

function parseDarwinReportedFree(
  value: string | undefined,
): number | undefined {
  if (value === undefined) {
    return undefined
  }
  const match = /System-wide memory free percentage:\s*([\d.]+)%/u.exec(value)
  if (!match) {
    return undefined
  }
  return Math.floor((Number(match[1]) / 100) * os.totalmem())
}

function parseSwapUsage(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined
  }
  // Capture the used number and its sysctl size suffix.
  const match = /used\s*=\s*([\d.]+)([KMG])/u.exec(value)
  return match ? parseByteCount(`${match[1]}${match[2]}`) : undefined
}

function meminfo(): Map<string, number> | undefined {
  try {
    const values = new Map<string, number>()
    const lines = readFileSync('/proc/meminfo', 'utf8').split(/\r?\n/)
    for (let i = 0, { length } = lines; i < length; i += 1) {
      const line = lines[i]!
      // Capture a meminfo key and its KiB value.
      const match = /^(\w+):\s*(\d+)\s*kB$/u.exec(line)
      if (match) {
        values.set(match[1]!, Number(match[2]) * 1024)
      }
    }
    return values
  } catch {
    return undefined
  }
}

function linuxPressure(): HostMemoryPressure {
  try {
    const value = readFileSync('/proc/pressure/memory', 'utf8')
    const full = /^full\s+avg10=([\d.]+)/mu.exec(value)
    if (!full) {
      return 'unknown'
    }
    return Number(full[1]) > 0 ? 'warning' : 'normal'
  } catch {
    return 'unknown'
  }
}

function darwinSnapshot(timeoutMs: number): HostMemorySnapshot {
  const pressureText = commandText(
    'sysctl',
    ['-n', 'kern.memorystatus_vm_pressure_level'],
    timeoutMs,
  )
  const reportedFree = parseDarwinReportedFree(
    commandText('memory_pressure', ['-Q'], timeoutMs),
  )
  const pressure = parseDarwinPressure(pressureText)
  const sensors: HostMemorySensor[] = [
    {
      name: 'kern.memorystatus_vm_pressure_level',
      status: pressure === 'unknown' ? 'unavailable' : 'ok',
    },
    {
      detail:
        'memory_pressure reports current free percentage; it is an estimate, not free-plus-inactive accounting.',
      name: 'memory_pressure -Q',
      status: reportedFree === undefined ? 'unavailable' : 'ok',
    },
  ]
  const swap = parseSwapUsage(
    commandText('sysctl', ['vm.swapusage'], timeoutMs),
  )
  if (swap === undefined) {
    sensors.push({
      name: 'vm.swapusage',
      role: 'context',
      status: 'unavailable',
    })
  }
  return {
    ...(swap === undefined ? {} : { occupiedSwapBytes: swap }),
    ...(reportedFree === undefined
      ? {}
      : { headroomSource: 'reported-free-estimate' as const }),
    physicalMemoryBytes: os.totalmem(),
    platform: process.platform,
    pressure,
    sampledAt: Date.now(),
    sensors,
    ...(reportedFree === undefined
      ? {}
      : { usableHeadroomBytes: reportedFree }),
  }
}

function linuxSnapshot(): HostMemorySnapshot {
  const values = meminfo()
  const headroom = values?.get('MemAvailable')
  const swapTotal = values?.get('SwapTotal')
  const swapFree = values?.get('SwapFree')
  const swap =
    swapTotal === undefined || swapFree === undefined
      ? undefined
      : swapTotal - swapFree
  const pressure = linuxPressure()
  return {
    ...(swap === undefined ? {} : { occupiedSwapBytes: swap }),
    ...(headroom === undefined ? {} : { headroomSource: 'available' as const }),
    physicalMemoryBytes: values?.get('MemTotal') ?? os.totalmem(),
    platform: process.platform,
    pressure,
    sampledAt: Date.now(),
    sensors: [
      {
        name: '/proc/meminfo MemAvailable',
        status: headroom === undefined ? 'unavailable' : 'ok',
      },
      {
        name: '/proc/pressure/memory',
        status: pressure === 'unknown' ? 'unavailable' : 'ok',
      },
    ],
    ...(headroom === undefined ? {} : { usableHeadroomBytes: headroom }),
  }
}

export function sampleHostMemory(
  options: HostMemorySampleOptions = {},
): HostMemorySnapshot {
  const timeoutMs = hostProbeTimeoutMs(options.timeoutMs)
  if (process.platform === 'darwin') {
    return darwinSnapshot(timeoutMs)
  }
  if (process.platform === 'linux') {
    return linuxSnapshot()
  }
  const headroom = os.freemem()
  return {
    ...(headroom > 0 ? { headroomSource: 'os-free' as const } : {}),
    physicalMemoryBytes: os.totalmem(),
    platform: process.platform,
    pressure: 'unknown',
    sampledAt: Date.now(),
    sensors: [
      { name: 'node:os freemem', status: headroom > 0 ? 'ok' : 'unavailable' },
    ],
    ...(headroom > 0 ? { usableHeadroomBytes: headroom } : {}),
  }
}

function hostProbeTimeoutMs(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) {
    return 5000
  }
  return Math.max(1, Math.min(5000, Math.floor(requested)))
}

export function evaluateHostMemory(
  snapshot: HostMemorySnapshot,
  options: { minimumHeadroomBytes?: number | undefined } = {},
): HostMemoryEvaluation {
  const minimumHeadroomBytes =
    options.minimumHeadroomBytes ?? MINIMUM_HOST_HEADROOM_BYTES
  if (
    !isFinitePositive(minimumHeadroomBytes) ||
    !isValidPressure(snapshot.pressure) ||
    !isFiniteOptional(snapshot.physicalMemoryBytes) ||
    !isFiniteOptional(snapshot.occupiedSwapBytes)
  ) {
    return { metric: 'telemetry', state: 'unknown' }
  }
  if (snapshot.pressure === 'critical') {
    return { metric: 'pressure', state: 'blocked' }
  }
  if (snapshot.pressure === 'warning') {
    // macOS memory_pressure reports 'warning' under swap use even when the
    // kernel pressure level is ok and headroom is large; blocking every heavy
    // job on that advisory made the gates hostage to background apps. A
    // warning defers to the headroom check below, which still fails closed.
    const pressureSensors = snapshot.sensors.filter(
      sensor => sensor.role !== 'context',
    )
    const sensorsOk =
      pressureSensors.length > 0 &&
      pressureSensors.every(sensor => sensor.status === 'ok')
    if (!sensorsOk) {
      return { metric: 'pressure', state: 'blocked' }
    }
  }
  if (!isFiniteNonnegative(snapshot.usableHeadroomBytes)) {
    return { metric: 'telemetry', state: 'unknown' }
  }
  if (snapshot.usableHeadroomBytes < minimumHeadroomBytes) {
    return { metric: 'headroom', state: 'blocked' }
  }
  return { metric: 'headroom', state: 'safe' }
}

export function hostMemoryStatus(snapshot: HostMemorySnapshot): string {
  const headroom = snapshot.usableHeadroomBytes
  const swap = snapshot.occupiedSwapBytes
  const sensorStatus = snapshot.sensors
    .map(sensor => `${sensor.name}:${sensor.status}`)
    .join(', ')
  return [
    `host pressure=${snapshot.pressure}`,
    `headroom=${formatHeadroom(headroom, snapshot.headroomSource)}`,
    `swap context=${formatMemoryMetric(swap)}`,
    `sensors=${sensorStatus || 'unknown'}`,
  ].join('; ')
}

export function formatGigabytes(bytes: number): string {
  return `${(bytes / GIB).toFixed(1)} GB`
}

function formatHeadroom(
  bytes: number | undefined,
  source: HostMemorySnapshot['headroomSource'],
): string {
  if (!isFiniteNonnegative(bytes)) {
    return bytes === undefined ? 'unknown' : 'invalid'
  }
  return `${formatGigabytes(bytes)} ${source ?? 'unspecified'}`
}

function formatMemoryMetric(bytes: number | undefined): string {
  if (!isFiniteNonnegative(bytes)) {
    return bytes === undefined ? 'unknown' : 'invalid'
  }
  return formatGigabytes(bytes)
}

function isFiniteNonnegative(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0
}

function isFiniteOptional(value: number | undefined): boolean {
  return value === undefined || (Number.isFinite(value) && value >= 0)
}

function isFinitePositive(value: number): boolean {
  return Number.isFinite(value) && value > 0
}

function isValidPressure(value: HostMemoryPressure): boolean {
  return (
    value === 'critical' ||
    value === 'normal' ||
    value === 'unknown' ||
    value === 'warning'
  )
}
