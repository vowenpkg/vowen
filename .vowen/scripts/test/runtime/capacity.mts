import crypto from 'node:crypto'
import os from 'node:os'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { Worker } from 'node:worker_threads'

const WORKLOAD = `
const { parentPort } = require('node:worker_threads');
const { performance } = require('node:perf_hooks');
function runBatch(value) {
  for (let index = 0; index < 8192; index++) {
    value = Math.imul(value ^ index, 1664525) + 1013904223 | 0;
  }
  return value;
}
let warmedValue = 1;
for (let warmup = 0; warmup < 32; warmup++) warmedValue = runBatch(warmedValue);
parentPort.on('message', ({ id, duration }) => {
  let value = warmedValue, batches = 0;
  const start = performance.now();
  do {
    value = runBatch(value);
    batches++;
  } while (performance.now() - start < duration);
  parentPort.postMessage({ id, batches, value });
});
parentPort.postMessage('ready');
`
export const CAPACITY_PROTOCOL_VERSION = 2
export const CAPACITY_SAMPLE_MS = 50

export interface CapacityIdentity {
  hardware: string
  runtime: string
  workload: string
  workers: number
}

export interface CapacityMeasurement {
  identity: CapacityIdentity
  measuredAt: number
  sampleMs: number
  serial: number[]
  parallel: number[]
}

export interface CapacityWorker {
  on(event: 'message', listener: (value: unknown) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
  postMessage(value: { id: number; duration: number }, transferList: []): void
  terminate(): Promise<number>
}

export function getCapacityIdentity(config: {
  workers: number
}): CapacityIdentity {
  if (!Number.isSafeInteger(config.workers) || config.workers < 1) {
    throw new RangeError(
      'Invalid capacity worker limit; expected a positive integer.',
    )
  }
  const available = os.availableParallelism()
  return {
    hardware: JSON.stringify([
      os.hostname(),
      process.platform,
      process.arch,
      os.cpus().map(cpu => cpu.model),
    ]),
    runtime: JSON.stringify([
      process.version,
      process.versions.v8,
      process.execArgv,
    ]),
    workload: crypto
      .createHash('sha256')
      .update(JSON.stringify([CAPACITY_PROTOCOL_VERSION, WORKLOAD]))
      .digest('hex'),
    workers: Math.min(available, config.workers),
  }
}

export function capacityIdentityKey(identity: CapacityIdentity): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify([identity.hardware, identity.runtime, identity.workload]),
    )
    .digest('hex')
}

interface CapacityWorkerConstructor {
  new (
    source: string,
    options: { eval: true; execArgv: string[] },
  ): CapacityWorker
}

export function createCapacityWorker(
  WorkerConstructor: CapacityWorkerConstructor = Worker,
): CapacityWorker {
  return new WorkerConstructor(WORKLOAD, { eval: true, execArgv: [] })
}

interface CapacityPoolPending {
  id: number
  participants: ReadonlySet<number>
  received: Set<number>
  reject: (error: Error) => void
  resolve: (throughput: number) => void
  started: number
  timer: ReturnType<typeof setTimeout>
  total: number
}

export class CapacityWorkerPool {
  private closing = false
  private failure: Error | undefined
  private id = 0
  private pending: CapacityPoolPending | undefined
  private ready: Set<number> | undefined = new Set()
  readonly workers: CapacityWorker[]

  constructor(workers: CapacityWorker[]) {
    this.workers = workers
    for (let index = 0; index < workers.length; index += 1) {
      const worker = workers[index]!
      worker.on('error', error => this.fail(error))
      worker.on('exit', () => {
        if (!this.closing) {
          this.fail(
            new Error(
              'Capacity worker exited before completing the measurement.',
            ),
          )
        }
      })
      worker.on('message', value => this.receive(index, value))
    }
  }

  fail(error: Error): void {
    this.failure ??= error
    if (this.pending) {
      const { reject, timer } = this.pending
      this.pending = undefined
      clearTimeout(timer)
      reject(error)
    }
  }

  receive(index: number, value: unknown): void {
    if (this.ready) {
      if (value !== 'ready') {
        this.fail(
          new Error('Capacity worker returned an invalid ready signal.'),
        )
        return
      }
      this.ready.add(index)
      return
    }
    const pending = this.pending
    if (!pending || !pending.participants.has(index)) {
      return
    }
    if (
      !value ||
      typeof value !== 'object' ||
      !('id' in value) ||
      value.id !== pending.id
    ) {
      return
    }
    if (
      pending.received.has(index) ||
      !('batches' in value) ||
      typeof value.batches !== 'number' ||
      !Number.isSafeInteger(value.batches) ||
      value.batches < 1
    ) {
      this.fail(new Error('Capacity worker returned an invalid sample.'))
      return
    }
    pending.received.add(index)
    pending.total += value.batches
    if (pending.received.size === pending.participants.size) {
      this.pending = undefined
      clearTimeout(pending.timer)
      pending.resolve(
        pending.total / Math.max(performance.now() - pending.started, 0.001),
      )
    }
  }

  async waitUntilReady(deadline: number): Promise<void> {
    while (this.ready && this.ready.size < this.workers.length) {
      if (this.failure) {
        throw this.failure
      }
      if (performance.now() >= deadline) {
        throw new Error('Capacity measurement exceeded its wall deadline.')
      }
      await new Promise(resolve => setTimeout(resolve, 1))
    }
    this.ready = undefined
    if (this.failure) {
      throw this.failure
    }
  }

  async sample(config: {
    participants: number
    sampleMs: number
    deadline: number
  }): Promise<number> {
    if (this.failure) {
      throw this.failure
    }
    const id = ++this.id
    const participants = new Set<number>()
    for (let index = 0; index < config.participants; index += 1) {
      participants.add(index)
    }
    return await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.fail(
            new Error('Capacity measurement exceeded its wall deadline.'),
          )
        },
        Math.max(0, config.deadline - performance.now()),
      )
      this.pending = {
        id,
        participants,
        received: new Set(),
        reject,
        resolve,
        started: performance.now(),
        timer,
        total: 0,
      }
      for (let index = 0; index < config.participants; index += 1) {
        try {
          this.workers[index]!.postMessage(
            { id, duration: config.sampleMs },
            [],
          )
        } catch (error) {
          this.fail(error instanceof Error ? error : new Error(String(error)))
        }
      }
    })
  }

  async terminate(): Promise<void> {
    this.closing = true
    await Promise.allSettled(this.workers.map(worker => worker.terminate()))
  }
}

export function validateCapacityLimits(config: {
  samples: number
  sampleMs: number
  timeoutMs: number
  workers: number
}): void {
  const values = [
    config.samples,
    config.sampleMs,
    config.timeoutMs,
    config.workers,
  ]
  if (values.some(value => !Number.isFinite(value) || value < 1)) {
    throw new RangeError('Capacity limits must be positive finite values.')
  }
  if (
    !Number.isSafeInteger(config.samples) ||
    config.samples > 5 ||
    config.sampleMs > 250 ||
    config.timeoutMs > 10_000
  ) {
    throw new RangeError(
      'Capacity calibration exceeds bounded sample or wall limits.',
    )
  }
  if (
    !Number.isSafeInteger(config.workers) ||
    config.workers > os.availableParallelism()
  ) {
    throw new RangeError('Capacity workers exceed available parallelism.')
  }
}

export async function measureCapacity(config: {
  identity: CapacityIdentity
  sampleMs?: number | undefined
  samples?: number | undefined
  timeoutMs?: number | undefined
  createWorker?: (() => CapacityWorker) | undefined
}): Promise<CapacityMeasurement> {
  const sampleMs = config.sampleMs ?? CAPACITY_SAMPLE_MS
  const samples = config.samples ?? 3
  const timeoutMs = config.timeoutMs ?? 5000
  validateCapacityLimits({
    samples,
    sampleMs,
    timeoutMs,
    workers: config.identity.workers,
  })
  const deadline = performance.now() + timeoutMs
  const workers: CapacityWorker[] = []
  let pool: CapacityWorkerPool | undefined
  const measurement: CapacityMeasurement = {
    identity: config.identity,
    measuredAt: Date.now(),
    sampleMs,
    serial: [],
    parallel: [],
  }
  try {
    for (let index = 0; index < config.identity.workers; index += 1) {
      workers.push((config.createWorker ?? createCapacityWorker)())
    }
    pool = new CapacityWorkerPool(workers)
    await pool.waitUntilReady(deadline)
    for (let index = 0; index < samples; index += 1) {
      for (const mode of ['serial', 'parallel'] as const) {
        if (performance.now() >= deadline) {
          throw new Error('Capacity measurement exceeded its wall deadline.')
        }
        measurement[mode].push(
          await pool.sample({
            participants: mode === 'serial' ? 1 : workers.length,
            sampleMs,
            deadline,
          }),
        )
      }
    }
    return measurement
  } finally {
    if (pool) {
      await pool.terminate()
    } else {
      await Promise.allSettled(workers.map(worker => worker.terminate()))
    }
  }
}
