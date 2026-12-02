import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createBackoff,
  sleep,
} from '../../../../.vowen/scripts/process/backoff.mts'

test('sleep resolves after the requested delay', async () => {
  const result = await sleep(1)
  assert.equal(result, undefined)
})

test('createBackoff uses defaults (factor 2, infinite cap, sleep) when options omitted', async () => {
  const backoff = createBackoff(1)
  assert.equal(backoff.currentMs(), 1)

  await backoff.wait()
  assert.equal(backoff.currentMs(), 2)

  await backoff.wait()
  assert.equal(backoff.currentMs(), 4)

  backoff.reset()
  assert.equal(backoff.currentMs(), 1)
})

test('createBackoff escalates by custom factor, caps at maxMs, and resets', async () => {
  const calls: number[] = []
  const backoff = createBackoff(10, {
    factor: 3,
    maxMs: 50,
    async sleeper(ms) {
      calls.push(ms)
    },
  })

  assert.equal(backoff.currentMs(), 10)

  await backoff.wait()
  assert.equal(backoff.currentMs(), 30)

  await backoff.wait()
  assert.equal(backoff.currentMs(), 50)

  await backoff.wait()
  assert.equal(backoff.currentMs(), 50)

  backoff.reset()
  assert.equal(backoff.currentMs(), 10)

  await backoff.wait()
  assert.deepEqual(calls, [10, 30, 50, 10])
})
