import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { isCI } from '../../env/ci.mts'
import { getPowerSnapshot } from '../../power-state.mts'
import { getCapacityIdentity, measureCapacity } from './capacity.mts'
import type { PowerSnapshot } from '../../power-state.mts'
import type { CapacityIdentity, CapacityMeasurement } from './capacity.mts'
import { resolveCapacityBudget } from './budget.mts'
import type { CapacityBudget } from './budget.mts'
import { loadCapacityReference, storeCapacityReference } from './cache.mts'

export interface CapacitySessionOptions {
  workers: () => Promise<number | undefined>
  ci?: boolean | undefined
  power?: typeof getPowerSnapshot | undefined
  measure?: typeof measureCapacity | undefined
  load?: typeof loadCapacityReference | undefined
  store?: typeof storeCapacityReference | undefined
  identity?: typeof getCapacityIdentity | undefined
  available?: (() => number) | undefined
  now?: (() => number) | undefined
  ttlMs?: number | undefined
}

export class CapacitySession {
  readonly options: CapacitySessionOptions
  private current: CapacityMeasurement | undefined
  private reference: CapacityMeasurement | undefined
  private refreshing: Promise<CapacityBudget> | undefined
  private key = ''
  private expires = 0
  private resolution: Parameters<typeof resolveCapacityBudget>[0] = {
    baseMs: 1,
    isCI: false,
    power: { state: 'unknown' },
  }
  private decision = resolveCapacityBudget(this.resolution)

  constructor(options: CapacitySessionOptions) {
    this.options = options
  }

  budget(baseMs: number): CapacityBudget {
    return resolveCapacityBudget({ ...this.resolution, baseMs })
  }

  decide(config: Parameters<typeof resolveCapacityBudget>[0]): CapacityBudget {
    this.resolution = config
    return resolveCapacityBudget(config)
  }

  async calibrate(
    power: PowerSnapshot,
    identity: CapacityIdentity,
  ): Promise<PowerSnapshot> {
    const options = this.options
    this.current = undefined
    this.reference = await (options.load ?? loadCapacityReference)({
      identity,
    })
    try {
      this.current = await (options.measure ?? measureCapacity)({ identity })
      const observed = await this.readPower()
      if (observed.state !== power.state) {
        this.current = undefined
        this.key = ''
        return observed
      }
      power = observed
      if (power.state === 'ac') {
        this.reference = this.current
        await (options.store ?? storeCapacityReference)({
          measurement: this.current,
          power,
        })
      }
    } catch {
      this.current = undefined
    }
    return power
  }

  async readPower(): Promise<PowerSnapshot> {
    try {
      return await (this.options.power ?? getPowerSnapshot)()
    } catch {
      return { state: 'unknown', batteryPercent: undefined }
    }
  }

  async refresh(): Promise<CapacityBudget> {
    this.refreshing ??= this.refreshOnce().finally(() => {
      this.refreshing = undefined
    })
    return await this.refreshing
  }

  async refreshOnce(): Promise<CapacityBudget> {
    const options = this.options
    if (options.ci ?? isCI()) {
      this.decision = this.decide({
        baseMs: 1,
        isCI: true,
        power: { state: 'unknown' },
      })
      return this.decision
    }
    let power = await this.readPower()
    this.decision = this.decide({ baseMs: 1, isCI: false, power })
    if (power.state === 'unknown') {
      this.key = ''
      return this.decision
    }
    const workers = await options.workers()
    if (workers === undefined) {
      return this.decision
    }
    const available = (options.available ?? os.availableParallelism)()
    const identity = (options.identity ?? getCapacityIdentity)({
      workers: Math.min(workers, available),
    })
    const now = (options.now ?? Date.now)()
    const key = JSON.stringify([
      power.state,
      Math.floor((power.batteryPercent ?? -1) / 5),
      identity,
      available,
    ])
    if (key !== this.key || now >= this.expires) {
      this.key = key
      this.expires = now + (options.ttlMs ?? 60_000)
      power = await this.calibrate(power, identity)
    }
    this.decision = this.decide({
      baseMs: 1,
      isCI: false,
      power,
      current: this.current,
      reference: this.reference,
    })
    return this.decision
  }
}

/**
 * Refuses work only when the capacity policy explicitly marks it unsafe.
 * The test and coverage runners do not call this admission helper; low battery
 * scales their time budgets instead of blocking correctness checks.
 */
export function assertCapacityAllowed(decision: CapacityBudget): void {
  if (decision.refused) {
    throw new Error(
      `Test execution refused: ${decision.reason}. Where: local test startup. Fix: connect AC power before running tests.`,
    )
  }
}

export async function configuredCapacityWorkers(config: {
  root: string
  args: readonly string[]
}): Promise<number | undefined> {
  if (config.args.includes('--no-file-parallelism')) {
    return 1
  }
  for (let index = 0; index < config.args.length; index += 1) {
    const arg = config.args[index]!
    const value =
      arg === '--maxWorkers'
        ? config.args[index + 1]
        : arg.startsWith('--maxWorkers=')
          ? arg.slice('--maxWorkers='.length)
          : undefined
    if (value !== undefined) {
      const workers = Number(value)
      if (Number.isSafeInteger(workers) && workers > 0) {
        return workers
      }
    }
  }
  return configuredWorkerExport(capacityConfigPath(config))
}

export async function configuredWorkerExport(
  configPath: string,
): Promise<number | undefined> {
  try {
    const module: unknown = await import(pathToFileURL(configPath).href)
    if (
      module !== null &&
      typeof module === 'object' &&
      'resolveMaxWorkers' in module &&
      typeof module.resolveMaxWorkers === 'function'
    ) {
      const workers: unknown = module.resolveMaxWorkers()
      if (
        typeof workers === 'number' &&
        Number.isSafeInteger(workers) &&
        workers > 0
      ) {
        return workers
      }
    }
  } catch {
    return undefined
  }
  return undefined
}

export function capacityConfigPath(config: {
  root: string
  args: readonly string[]
}): string {
  let filename = '.config/repo/vitest.config.mts'
  for (let index = 0; index < config.args.length; index += 1) {
    const arg = config.args[index]!
    if ((arg === '--config' || arg === '-c') && config.args[index + 1]) {
      filename = config.args[++index]!
    } else if (arg.startsWith('--config=')) {
      filename = arg.slice('--config='.length)
    }
  }
  return path.resolve(config.root, filename)
}
