import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CapacityWorkerPool,
  capacityIdentityKey,
  createCapacityWorker,
  getCapacityIdentity,
  measureCapacity,
  validateCapacityLimits,
} from '../../../.vowen/scripts/test/runtime/capacity.mts'
import type {
  CapacityIdentity,
  CapacityWorker,
} from '../../../.vowen/scripts/test/runtime/capacity.mts'
import {
  loadCapacityReference,
  storeCapacityReference,
} from '../../../.vowen/scripts/test/runtime/cache.mts'
import { hasRuntimeProfiling } from '../../../.vowen/scripts/test/runtime/profiling.mts'

const identity: CapacityIdentity = {
  hardware: 'host',
  runtime: 'node',
  workload: 'test',
  workers: 2,
}

const measurement = {
  identity,
  measuredAt: 100,
  sampleMs: 25,
  serial: [10, 11],
  parallel: [20, 21],
}

class FakeWorker implements CapacityWorker {
  readonly listeners = new Map<string, Array<(value: never) => void>>()
  readonly messages: Array<{ id: number; duration: number }> = []
  terminated = false
  invalid = false

  on(event: string, listener: (value: never) => void): void {
    const listeners = this.listeners.get(event) ?? []
    listeners.push(listener)
    this.listeners.set(event, listeners)
    if (event === 'message' && listeners.length === 1) {
      queueMicrotask(() => this.emit('message', 'ready'))
    }
  }

  emit(event: string, value: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener(value as never)
    }
  }

  postMessage(message: { id: number; duration: number }): void {
    this.messages.push(message)
    queueMicrotask(() =>
      this.emit(
        'message',
        this.invalid
          ? { id: message.id, batches: 0 }
          : { id: message.id, batches: 4 },
      ),
    )
  }

  async terminate(): Promise<number> {
    this.terminated = true
    return 0
  }
}

function memoryCache(initial: unknown = measurement) {
  let value: unknown = initial
  return {
    cache: {
      async get<T>() {
        return value as T | undefined
      },
      async set<T>(_key: string, next: T) {
        value = next
      },
    },
    read: () => value,
  }
}

test('capacity identities are stable and validate worker limits', () => {
  assert.equal(capacityIdentityKey(identity), capacityIdentityKey(identity))
  assert.notEqual(
    capacityIdentityKey(identity),
    capacityIdentityKey({ ...identity, hardware: 'other' }),
  )
  assert.throws(() => getCapacityIdentity({ workers: 0 }), RangeError)
  assert.ok(getCapacityIdentity({ workers: 1 }).workers >= 1)
})

test('capacity worker factory configures an injectable worker without running it', () => {
  let configured: { source: string; options: unknown } | undefined
  class CapturingWorker extends FakeWorker {
    constructor(source: string, options: unknown) {
      super()
      configured = { source, options }
    }
  }
  assert.ok(createCapacityWorker(CapturingWorker) instanceof CapturingWorker)
  assert.match(configured!.source, /runBatch/u)
  assert.deepEqual(configured!.options, { eval: true, execArgv: [] })
})

test('capacity limits reject invalid, excessive, and unavailable workers', () => {
  for (const config of [
    { samples: 0, sampleMs: 50, timeoutMs: 100, workers: 1 },
    { samples: 6, sampleMs: 50, timeoutMs: 100, workers: 1 },
    { samples: 1, sampleMs: 251, timeoutMs: 100, workers: 1 },
    { samples: 1, sampleMs: 50, timeoutMs: 10_001, workers: 1 },
  ]) {
    assert.throws(() => validateCapacityLimits(config), RangeError)
  }
  assert.doesNotThrow(() =>
    validateCapacityLimits({
      samples: 1,
      sampleMs: 50,
      timeoutMs: 100,
      workers: 1,
    }),
  )
})

test('capacity measurement uses injected workers and always terminates them', async () => {
  const workers: FakeWorker[] = []
  const result = await measureCapacity({
    identity,
    sampleMs: 1,
    samples: 1,
    timeoutMs: 1000,
    createWorker: () => {
      const worker = new FakeWorker()
      workers.push(worker)
      return worker
    },
  })
  assert.equal(result.serial.length, 1)
  assert.equal(result.parallel.length, 1)
  assert.ok(result.serial[0]! > 0)
  assert.ok(result.parallel[0]! > 0)
  assert.ok(workers.every(worker => worker.terminated))
})

test('capacity measurement rejects malformed samples and terminates workers', async () => {
  const workers: FakeWorker[] = []
  await assert.rejects(
    measureCapacity({
      identity,
      sampleMs: 1,
      samples: 1,
      timeoutMs: 1000,
      createWorker: () => {
        const worker = new FakeWorker()
        worker.invalid = true
        workers.push(worker)
        return worker
      },
    }),
    /invalid sample/u,
  )
  assert.ok(workers.every(worker => worker.terminated))
})

test('capacity worker pool rejects malformed readiness and invalid samples', async () => {
  const worker = new FakeWorker()
  const pool = new CapacityWorkerPool([worker])
  worker.emit('message', 'not-ready')
  await assert.rejects(
    pool.waitUntilReady(performance.now() + 10),
    /invalid ready/u,
  )
  await pool.terminate()
})

test('capacity worker pool resolves valid samples and rejects explicit failure', async () => {
  const worker = new FakeWorker()
  const pool = new CapacityWorkerPool([worker])
  await pool.waitUntilReady(performance.now() + 100)
  const sample = pool.sample({
    participants: 1,
    sampleMs: 1,
    deadline: performance.now() + 1000,
  })
  assert.ok((await sample) > 0)
  await pool.terminate()

  const failedWorker = new FakeWorker()
  const failedPool = new CapacityWorkerPool([failedWorker])
  await failedPool.waitUntilReady(performance.now() + 100)
  const failedSample = failedPool.sample({
    participants: 1,
    sampleMs: 1,
    deadline: performance.now() + 1000,
  })
  failedPool.fail(new Error('injected worker failure'))
  await assert.rejects(failedSample, /injected worker failure/u)
  await failedPool.terminate()
})

test('capacity reference cache validates age, identity, power source, and failures', async () => {
  const stored = memoryCache()
  assert.equal(
    await loadCapacityReference({
      identity,
      now: 110,
      ttlMs: 20,
      cache: stored.cache,
    }),
    measurement,
  )
  assert.equal(
    await loadCapacityReference({
      identity,
      now: 200,
      ttlMs: 20,
      cache: stored.cache,
    }),
    undefined,
  )
  assert.equal(
    await loadCapacityReference({
      identity: { ...identity, runtime: 'other' },
      now: 110,
      ttlMs: 20,
      cache: stored.cache,
    }),
    undefined,
  )
  assert.equal(
    await storeCapacityReference({
      measurement,
      power: { state: 'battery' },
      cache: stored.cache,
    }),
    false,
  )
  assert.equal(
    await storeCapacityReference({
      measurement,
      power: { state: 'ac' },
      cache: stored.cache,
    }),
    true,
  )
  assert.equal(stored.read(), measurement)
  const failingCache = {
    async get() {
      throw new Error('read failed')
    },
    async set() {
      throw new Error('write failed')
    },
  }
  assert.equal(
    await loadCapacityReference({ identity, cache: failingCache }),
    undefined,
  )
  assert.equal(
    await storeCapacityReference({
      measurement,
      power: { state: 'ac' },
      cache: failingCache,
    }),
    false,
  )
})

test('runtime profiling detection recognizes markers and ignores ordinary args', () => {
  assert.equal(hasRuntimeProfiling(['node', '--cpu-prof']), true)
  assert.equal(hasRuntimeProfiling(['--import=profile-preload.mts']), true)
  assert.equal(hasRuntimeProfiling(['node', '--maxWorkers=2']), false)
  assert.equal(hasRuntimeProfiling([]), false)
})
