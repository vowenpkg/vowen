import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import {
  sleep,
  yieldToEventLoop,
} from '../../../../.vowen/scripts/promises/timers.mts'

describe('timers', () => {
  it('sleep passes positive ms to setTimeout and clamps non-positive values to 0', async t => {
    const calls: number[] = []
    const originalSetTimeout = globalThis.setTimeout
    t.mock.method(globalThis, 'setTimeout', ((
      cb: (...args: unknown[]) => void,
      ms?: number,
    ) => {
      calls.push(ms ?? -1)
      return originalSetTimeout(cb, 0)
    }) as typeof globalThis.setTimeout)

    await sleep(25)
    await sleep(0)
    await sleep(-10)

    assert.deepEqual(calls, [25, 0, 0])
  })

  it('yieldToEventLoop schedules a 0ms timer and resolves after microtasks', async () => {
    const order: string[] = []
    const promise = yieldToEventLoop().then(() => {
      order.push('after-yield')
    })
    queueMicrotask(() => {
      order.push('microtask')
    })

    await promise
    assert.deepEqual(order, ['microtask', 'after-yield'])
    mock.restoreAll()
  })
})
