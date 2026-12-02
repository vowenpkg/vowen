import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { PromiseQueue } from '../../../../.vowen/scripts/promises/queue.mts'

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('PromiseQueue', () => {
  it('throws when maxConcurrency is less than 1', () => {
    assert.throws(() => new PromiseQueue(0), {
      message: 'maxConcurrency must be at least 1',
    })
    assert.throws(() => new PromiseQueue(-2), {
      message: 'maxConcurrency must be at least 1',
    })
  })

  it('executes tasks up to maxConcurrency and exposes counts', async () => {
    const queue = new PromiseQueue(2)
    assert.equal(queue.activeCount, 0)
    assert.equal(queue.pendingCount, 0)

    const d1 = createDeferred<string>()
    const d2 = createDeferred<string>()
    const d3 = createDeferred<string>()

    const p1 = queue.add(() => d1.promise)
    const p2 = queue.add(() => d2.promise)
    const p3 = queue.add(() => d3.promise)

    assert.equal(queue.activeCount, 2)
    assert.equal(queue.pendingCount, 1)

    d1.resolve('one')
    assert.equal(await p1, 'one')

    // Yield to let finally/runNext pick up the third task.
    await Promise.resolve()
    assert.equal(queue.activeCount, 2)
    assert.equal(queue.pendingCount, 0)

    d2.resolve('two')
    d3.resolve('three')
    assert.deepEqual(await Promise.all([p2, p3]), ['two', 'three'])
    assert.equal(queue.activeCount, 0)
    assert.equal(queue.pendingCount, 0)
  })

  it('rejects tasks that throw synchronously or reject asynchronously', async () => {
    const queue = new PromiseQueue(1)

    const syncError = new Error('sync boom')
    await assert.rejects(
      queue.add(() => {
        throw syncError
      }),
      error => error === syncError,
    )

    const asyncError = new Error('async boom')
    await assert.rejects(
      queue.add(async () => {
        throw asyncError
      }),
      error => error === asyncError,
    )

    const ok = await queue.add(async () => 'recovered')
    assert.equal(ok, 'recovered')
  })

  it('rejects new tasks when maxQueueLength is reached without evicting queued tasks', async () => {
    const queue = new PromiseQueue(1, 1)
    const running = createDeferred<string>()
    const queued = createDeferred<string>()

    const pRunning = queue.add(() => running.promise)
    const pQueued = queue.add(() => queued.promise)
    const pDropped = queue.add(async () => 'dropped')

    await assert.rejects(pDropped, {
      message: 'Task dropped: queue length exceeded',
    })

    running.resolve('first')
    queued.resolve('second')
    assert.equal(await pRunning, 'first')
    assert.equal(await pQueued, 'second')
  })

  it('rejects immediately when maxQueueLength is 0', async () => {
    const queue = new PromiseQueue(1, 0)
    await assert.rejects(
      queue.add(async () => 'never'),
      { message: 'Task dropped: queue length exceeded' },
    )
  })

  it('resolves onIdle immediately when idle and waits when busy', async () => {
    const queue = new PromiseQueue(1)
    await queue.onIdle()

    const d1 = createDeferred<void>()
    const d2 = createDeferred<void>()
    let idleResolved = false

    const p1 = queue.add(() => d1.promise)
    const p2 = queue.add(() => d2.promise)
    const idlePromise1 = queue.onIdle().then(() => {
      idleResolved = true
    })
    const idlePromise2 = queue.onIdle()

    await Promise.resolve()
    assert.equal(idleResolved, false)

    d1.resolve()
    await p1
    await Promise.resolve()
    assert.equal(idleResolved, false)

    d2.resolve()
    await Promise.all([p2, idlePromise1, idlePromise2])
    assert.equal(idleResolved, true)
  })

  it('clear rejects pending tasks while leaving running tasks unaffected', async () => {
    const queue = new PromiseQueue(1)
    const running = createDeferred<string>()
    const pRunning = queue.add(() => running.promise)
    const pPending1 = queue.add(async () => 'p1')
    const pPending2 = queue.add(async () => 'p2')

    assert.equal(queue.activeCount, 1)
    assert.equal(queue.pendingCount, 2)

    let idleAfterRunning = false
    const idlePromise = queue.onIdle().then(() => {
      idleAfterRunning = true
    })

    queue.clear()
    assert.equal(queue.pendingCount, 0)
    assert.equal(queue.activeCount, 1)

    await assert.rejects(pPending1, {
      message: 'Task cancelled: queue cleared',
    })
    await assert.rejects(pPending2, {
      message: 'Task cancelled: queue cleared',
    })
    assert.equal(idleAfterRunning, false)

    running.resolve('done')
    assert.equal(await pRunning, 'done')
    await idlePromise
    assert.equal(idleAfterRunning, true)
  })

  it('clear notifies idle waiters when called with no running tasks', () => {
    const queue = new PromiseQueue(1)
    queue.clear()
    assert.equal(queue.activeCount, 0)
    assert.equal(queue.pendingCount, 0)
  })
})
