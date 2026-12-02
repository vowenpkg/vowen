import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import { performance } from 'node:perf_hooks'
import { describe, test } from 'node:test'
import {
  CAPACITY_PROTOCOL_VERSION,
  CAPACITY_SAMPLE_MS,
  capacityIdentityKey,
  CapacityWorkerPool,
  createCapacityWorker,
  getCapacityIdentity,
  measureCapacity,
  validateCapacityLimits,
  type CapacityWorker,
} from '../../../../../.vowen/scripts/test/runtime/capacity.mts'

class FakeCapacityWorker extends EventEmitter implements CapacityWorker {
  readonly posted: Array<{ id: number; duration: number }> = []
  terminated = 0
  postError: unknown
  autoReply: ((value: { id: number; duration: number }) => void) | undefined

  postMessage(value: { id: number; duration: number }): void {
    this.posted.push(value)
    if (this.postError !== undefined) {
      throw this.postError
    }
    this.autoReply?.(value)
  }

  async terminate(): Promise<number> {
    this.terminated += 1
    this.emit('exit', 0)
    return 0
  }
}

describe('capacity identity and limits', () => {
  test('getCapacityIdentity validates worker counts and clamps to available parallelism', () => {
    for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => getCapacityIdentity({ workers: invalid }), RangeError)
    }

    const available = os.availableParallelism()
    const clamped = getCapacityIdentity({ workers: available + 10 })
    assert.equal(clamped.workers, available)
    assert.equal(getCapacityIdentity({ workers: 1 }).workers, 1)
    assert.ok(clamped.workload.length === 64)
    assert.equal(CAPACITY_PROTOCOL_VERSION, 2)
    assert.equal(CAPACITY_SAMPLE_MS, 50)
  })

  test('capacityIdentityKey ignores worker count and changes when hardware/runtime/workload change', () => {
    const base = getCapacityIdentity({ workers: 1 })
    const moreWorkers = { ...base, workers: 4 }
    assert.equal(capacityIdentityKey(base), capacityIdentityKey(moreWorkers))
    assert.notEqual(
      capacityIdentityKey(base),
      capacityIdentityKey({ ...base, workload: 'other' }),
    )
  })

  test('validateCapacityLimits enforces finite bounds and available parallelism', () => {
    const available = os.availableParallelism()
    assert.doesNotThrow(() =>
      validateCapacityLimits({
        samples: 3,
        sampleMs: 50,
        timeoutMs: 5000,
        workers: 1,
      }),
    )

    for (const bad of [
      { samples: 0, sampleMs: 50, timeoutMs: 5000, workers: 1 },
      { samples: 3, sampleMs: Number.NaN, timeoutMs: 5000, workers: 1 },
      { samples: 3, sampleMs: 50, timeoutMs: 0, workers: 1 },
      { samples: 3, sampleMs: 50, timeoutMs: 5000, workers: 0.5 },
    ]) {
      assert.throws(() => validateCapacityLimits(bad), /positive finite values/)
    }

    for (const over of [
      { samples: 1.5, sampleMs: 50, timeoutMs: 5000, workers: 1 },
      { samples: 6, sampleMs: 50, timeoutMs: 5000, workers: 1 },
      { samples: 3, sampleMs: 251, timeoutMs: 5000, workers: 1 },
      { samples: 3, sampleMs: 50, timeoutMs: 10_001, workers: 1 },
    ]) {
      assert.throws(
        () => validateCapacityLimits(over),
        /exceeds bounded sample or wall limits/,
      )
    }

    for (const badWorkers of [1.5, available + 1]) {
      assert.throws(
        () =>
          validateCapacityLimits({
            samples: 1,
            sampleMs: 50,
            timeoutMs: 5000,
            workers: badWorkers,
          }),
        /exceed available parallelism/,
      )
    }
  })

  test('createCapacityWorker constructs a worker with eval and empty execArgv', () => {
    let capturedSource = ''
    let capturedOptions: { eval: true; execArgv: string[] } | undefined
    class StubWorker extends FakeCapacityWorker {
      constructor(source: string, options: { eval: true; execArgv: string[] }) {
        super()
        capturedSource = source
        capturedOptions = options
      }
    }

    const worker = createCapacityWorker(StubWorker)
    assert.ok(worker instanceof StubWorker)
    assert.match(capturedSource, /parentPort\.postMessage\('ready'\)/)
    assert.deepEqual(capturedOptions, { eval: true, execArgv: [] })
  })
})

describe('CapacityWorkerPool', () => {
  test('waits for ready signal and handles invalid ready signal or delayed error', async () => {
    const w1 = new FakeCapacityWorker()
    const w2 = new FakeCapacityWorker()
    const pool = new CapacityWorkerPool([w1, w2])

    setTimeout(() => {
      w1.emit('message', 'ready')
      w2.emit('message', 'ready')
    }, 2)
    await pool.waitUntilReady(performance.now() + 1000)

    const badReadyWorker = new FakeCapacityWorker()
    const badReadyPool = new CapacityWorkerPool([badReadyWorker])
    badReadyWorker.emit('message', 'not-ready')
    await assert.rejects(
      () => badReadyPool.waitUntilReady(performance.now() + 1000),
      /invalid ready signal/,
    )

    const postReadyErrorWorker = new FakeCapacityWorker()
    const postReadyPool = new CapacityWorkerPool([postReadyErrorWorker])
    postReadyErrorWorker.emit('message', 'ready')
    postReadyErrorWorker.emit('error', new Error('late failure'))
    await assert.rejects(
      () => postReadyPool.waitUntilReady(performance.now() + 1000),
      /late failure/,
    )

    const stalledWorker = new FakeCapacityWorker()
    const stalledPool = new CapacityWorkerPool([stalledWorker])
    await assert.rejects(
      () => stalledPool.waitUntilReady(performance.now() - 1),
      /wall deadline/,
    )
  })

  test('ignores stray/stale messages, rejects invalid samples, and preserves first failure', async () => {
    const w1 = new FakeCapacityWorker()
    const w2 = new FakeCapacityWorker()
    const pool = new CapacityWorkerPool([w1, w2])
    w1.emit('message', 'ready')
    w2.emit('message', 'ready')
    await pool.waitUntilReady(performance.now() + 1000)

    // No pending sample yet -> ignored
    pool.receive(0, { id: 1, batches: 10 })

    // Valid sample for participant 0 only; participant 1 message is ignored
    const samplePromise = pool.sample({
      participants: 1,
      sampleMs: 5,
      deadline: performance.now() + 1000,
    })
    const sentId = w1.posted[0]!.id
    // Non-participant ignored
    w2.emit('message', { id: sentId, batches: 5 })
    // Null, primitive, missing id, wrong id ignored
    w1.emit('message', null)
    w1.emit('message', 'stray')
    w1.emit('message', {})
    w1.emit('message', { id: sentId + 99, batches: 5 })
    // Valid sample resolves
    w1.emit('message', { id: sentId, batches: 12 })
    const throughput = await samplePromise
    assert.ok(throughput > 0)

    // Duplicate sample from same worker fails
    const dupPool = new CapacityWorkerPool([w1, w2])
    // Attach fresh workers so listeners don't collide
    const d1 = new FakeCapacityWorker()
    const d2 = new FakeCapacityWorker()
    const duplicatePool = new CapacityWorkerPool([d1, d2])
    d1.emit('message', 'ready')
    d2.emit('message', 'ready')
    await duplicatePool.waitUntilReady(performance.now() + 1000)
    const dupPromise = duplicatePool.sample({
      participants: 2,
      sampleMs: 5,
      deadline: performance.now() + 1000,
    })
    const dupId = d1.posted[0]!.id
    d1.emit('message', { id: dupId, batches: 3 })
    d1.emit('message', { id: dupId, batches: 4 })
    await assert.rejects(() => dupPromise, /invalid sample/)
    // Subsequent sample() rejects immediately with stored failure; second fail does not overwrite
    duplicatePool.fail(new Error('second error'))
    await assert.rejects(
      () =>
        duplicatePool.sample({
          participants: 1,
          sampleMs: 5,
          deadline: performance.now() + 1000,
        }),
      /invalid sample/,
    )
    await dupPool.terminate()

    // Invalid batch payloads
    for (const badPayload of [
      { batches: 1 },
      { id: 1 },
      { id: 1, batches: 'bad' },
      { id: 1, batches: 1.5 },
      { id: 1, batches: 0 },
    ]) {
      const p1 = new FakeCapacityWorker()
      const p = new CapacityWorkerPool([p1])
      p1.emit('message', 'ready')
      await p.waitUntilReady(performance.now() + 1000)
      if ('id' in badPayload) {
        const s = p.sample({
          participants: 1,
          sampleMs: 5,
          deadline: performance.now() + 1000,
        })
        p1.emit('message', { ...badPayload, id: p1.posted[0]!.id })
        await assert.rejects(() => s, /invalid sample/)
      }
      await p.terminate()
    }
  })

  test('handles worker exit, wall timeout during sample, and postMessage throws', async () => {
    const exitWorker = new FakeCapacityWorker()
    const exitPool = new CapacityWorkerPool([exitWorker])
    exitWorker.emit('message', 'ready')
    await exitPool.waitUntilReady(performance.now() + 1000)
    const exitSample = exitPool.sample({
      participants: 1,
      sampleMs: 5,
      deadline: performance.now() + 1000,
    })
    exitWorker.emit('exit', 1)
    await assert.rejects(() => exitSample, /exited before completing/)

    const timeoutWorker = new FakeCapacityWorker()
    const timeoutPool = new CapacityWorkerPool([timeoutWorker])
    timeoutWorker.emit('message', 'ready')
    await timeoutPool.waitUntilReady(performance.now() + 1000)
    await assert.rejects(
      () =>
        timeoutPool.sample({
          participants: 1,
          sampleMs: 5,
          deadline: performance.now() + 2,
        }),
      /wall deadline/,
    )

    for (const thrown of [new Error('post failed'), 'string post failure']) {
      const errWorker = new FakeCapacityWorker()
      errWorker.postError = thrown
      const errPool = new CapacityWorkerPool([errWorker])
      errWorker.emit('message', 'ready')
      await errPool.waitUntilReady(performance.now() + 1000)
      await assert.rejects(
        () =>
          errPool.sample({
            participants: 1,
            sampleMs: 5,
            deadline: performance.now() + 1000,
          }),
        thrown instanceof Error ? /post failed/ : /string post failure/,
      )
      await errPool.terminate()
    }
  })
})

describe('measureCapacity', () => {
  test('measures serial and parallel samples with injected workers and terminates pool', async () => {
    const created: FakeCapacityWorker[] = []
    const identity = getCapacityIdentity({
      workers: Math.min(2, os.availableParallelism()),
    })
    const result = await measureCapacity({
      identity,
      samples: 2,
      sampleMs: 1,
      timeoutMs: 2000,
      createWorker: () => {
        const worker = new FakeCapacityWorker()
        worker.autoReply = ({ id }) => {
          queueMicrotask(() => {
            worker.emit('message', { id, batches: 10 })
          })
        }
        created.push(worker)
        queueMicrotask(() => {
          worker.emit('message', 'ready')
        })
        return worker
      },
    })

    assert.equal(result.identity, identity)
    assert.equal(result.sampleMs, 1)
    assert.equal(result.serial.length, 2)
    assert.equal(result.parallel.length, 2)
    assert.equal(created.length, identity.workers)
    assert.ok(created.every(worker => worker.terminated === 1))
  })

  test('cleans up already-created workers if createWorker throws before pool creation', async () => {
    const first = new FakeCapacityWorker()
    let count = 0
    const identity = {
      ...getCapacityIdentity({ workers: 1 }),
      workers: Math.min(2, os.availableParallelism()),
    }
    // Force at least 2 workers if availableParallelism >= 2, else test single-worker throw
    const twoWorkersIdentity =
      os.availableParallelism() >= 2 ? { ...identity, workers: 2 } : identity

    await assert.rejects(
      () =>
        measureCapacity({
          identity: twoWorkersIdentity,
          samples: 1,
          sampleMs: 1,
          timeoutMs: 1000,
          createWorker: () => {
            count += 1
            if (count === 1 && twoWorkersIdentity.workers > 1) {
              return first
            }
            throw new Error('worker creation boom')
          },
        }),
      /worker creation boom/,
    )
    if (twoWorkersIdentity.workers > 1) {
      assert.equal(first.terminated, 1)
    }
  })

  test('aborts sample loop when wall deadline expires after waitUntilReady', async t => {
    let calls = 0
    t.mock.method(performance, 'now', () => {
      calls += 1
      // Call 1: compute deadline = 100 + 1000. Call 2: inside waitUntilReady loop.
      // Call 3+: inside measureCapacity sample loop -> exceeds deadline.
      return calls <= 2 ? 100 : 5000
    })

    const worker = new FakeCapacityWorker()
    queueMicrotask(() => {
      worker.emit('message', 'ready')
    })

    await assert.rejects(
      () =>
        measureCapacity({
          identity: getCapacityIdentity({ workers: 1 }),
          samples: 1,
          sampleMs: 1,
          timeoutMs: 1000,
          createWorker: () => worker,
        }),
      /wall deadline/,
    )
    assert.equal(worker.terminated, 1)
  })

  test('runs a real CapacityWorker end-to-end with default options', async () => {
    const identity = getCapacityIdentity({ workers: 1 })
    const result = await measureCapacity({
      identity,
      samples: 1,
      sampleMs: 1,
      timeoutMs: 5000,
    })
    assert.equal(result.serial.length, 1)
    assert.equal(result.parallel.length, 1)
    assert.ok(result.serial[0]! > 0)
    assert.ok(result.parallel[0]! > 0)
  })
})
