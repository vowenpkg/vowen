import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createBalancerRefresh } from '../../../../../../.vowen/scripts/ai/balancer/refresh/runtime.mts'
import {
  clearPath,
  setPath,
} from '../../../../../../.vowen/scripts/paths/runtime.mts'

class FakeResponse extends EventEmitter {}

function makeResponse(): FakeResponse & ServerResponse {
  return new FakeResponse() as FakeResponse & ServerResponse
}

test('createBalancerRefresh handles disable policy, notifications, and fingerprint errors', async () => {
  let current = 'fp-1'
  let shouldThrow = false
  let requested = false
  const notes: string[] = []

  const disabled = await createBalancerRefresh({
    fingerprint: async () => {
      if (shouldThrow) {
        throw new Error('fs error')
      }
      return current
    },
    notify: message => notes.push(message),
    onIdle: () => {},
    policy: 'disable',
    request: async () => requested,
    supervised: false,
  })

  assert.equal(disabled.isDraining(), false)
  assert.equal(disabled.health().source, 'current')

  current = 'fp-2'
  await disabled.tick()
  await disabled.tick()
  // Disabled policy ignores unrequested source changes.
  assert.equal(disabled.health().source, 'current')
  assert.equal(notes.length, 0)

  // Unsupervised notify emits once per fingerprint after 2 stable ticks.
  const notifyUnsup = await createBalancerRefresh({
    fingerprint: async () => {
      if (shouldThrow) {
        throw new Error('fs error')
      }
      return current
    },
    notify: message => notes.push(message),
    onIdle: () => {},
    policy: 'notify',
    request: async () => requested,
    supervised: false,
  })

  current = 'fp-3'
  await notifyUnsup.tick()
  assert.equal(notifyUnsup.health().source, 'available')
  assert.equal(notes.length, 0)
  await notifyUnsup.tick()
  assert.equal(notes.length, 1)
  assert.match(notes[0]!, /install its service before refreshing/)
  await notifyUnsup.tick()
  assert.equal(notes.length, 1)

  // Supervised notify emits supervised hint when not explicitly requested.
  const notifySup = await createBalancerRefresh({
    fingerprint: async () => {
      if (shouldThrow) {
        throw new Error('fs error')
      }
      return current
    },
    notify: message => notes.push(message),
    onIdle: () => {},
    policy: 'notify',
    request: async () => false,
    supervised: true,
  })
  current = 'fp-4'
  await notifySup.tick()
  await notifySup.tick()
  assert.equal(notes.length, 2)
  assert.match(notes[1]!, /run pnpm run ai-balancer:refresh/)

  // Fingerprint error marks source unavailable.
  shouldThrow = true
  await notifySup.tick()
  assert.equal(notifySup.health().source, 'unavailable')
  shouldThrow = false
  requested = false

  // Reverting back to initial clears pending=false.
  current = 'fp-3'
  await notifySup.tick()
  await notifySup.tick()
  assert.equal(notifySup.health().source, 'current')
  assert.equal(notifySup.health().pending, false)
})

test('createBalancerRefresh handles auto refresh, validation failures, source drift, and active requests', async () => {
  let current = 'fp-init'
  let valid = true
  let driftDuringValidate = false
  let driftInIdle = false
  let idleCount = 0
  const cleared: string[] = []

  const controller = await createBalancerRefresh({
    clear: async instance => {
      cleared.push(instance)
    },
    fingerprint: async () => {
      const value = current
      if (driftDuringValidate) {
        current = 'fp-drifted-validate'
        driftDuringValidate = false
      }
      if (driftInIdle) {
        driftInIdle = false
        current = 'fp-drifted-idle'
        return current
      }
      return value
    },
    onIdle: () => {
      idleCount += 1
    },
    policy: 'auto',
    request: async () => false,
    supervised: true,
    validate: async () => valid,
  })

  // Unchanged initial stays current without invoking validate.
  await controller.tick()
  await controller.tick()
  assert.equal(controller.health().pending, false)

  // Validation returning false marks source unavailable.
  current = 'fp-v1'
  valid = false
  await controller.tick()
  await controller.tick()
  assert.equal(controller.health().source, 'unavailable')
  assert.equal(controller.health().pending, false)

  // Fingerprint changing during validate marks unavailable.
  valid = true
  current = 'fp-v2'
  await controller.tick()
  driftDuringValidate = true
  await controller.tick()
  assert.equal(controller.health().source, 'unavailable')

  // Track an active request: finish + close only decrements once.
  const res = makeResponse()
  controller.track(res)
  assert.equal(controller.health().activeRequests, 1)

  // Fingerprint drift inside idle() aborts stop and resets stable=1.
  current = 'fp-v3'
  await controller.tick()
  await controller.tick()
  assert.equal(controller.health().pending, true)
  driftInIdle = true
  res.emit('finish')
  res.emit('close')
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(idleCount, 0)
  assert.equal(controller.health().activeRequests, 0)

  // With pending=true and stable=1 (< 2), another tracked request finishing hits the stable<2 guard in idle().
  const res2 = makeResponse()
  controller.track(res2)
  res2.emit('finish')
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(idleCount, 0)

  // Two stable ticks on drifted value complete idle refresh.
  await controller.tick()
  await controller.tick()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(idleCount, 1)
  assert.equal(cleared.length, 1)

  // Subsequent ticks while stopping=true return early.
  await controller.tick()
  assert.equal(idleCount, 1)
})

test('createBalancerRefresh handles shutdown drain, concurrent ticks, timer start/stop, and clear failures', async () => {
  let resolveFp!: (value: string) => void
  let blockFp = false
  let failClear = false
  let drainCalls = 0
  let idleCalls = 0

  const controller = await createBalancerRefresh({
    clear: async () => {
      if (failClear) {
        throw new Error('clear failed')
      }
    },
    fingerprint: async () => {
      if (blockFp) {
        return new Promise<string>(resolve => {
          resolveFp = resolve
        })
      }
      return 'fp-base'
    },
    intervalMs: 60_000,
    onDrain: () => {
      drainCalls += 1
    },
    onIdle: () => {
      idleCalls += 1
    },
    policy: 'notify',
    request: async () => false,
    supervised: true,
  })

  controller.start()
  controller.start()
  controller.stop()
  controller.stop()

  // Concurrent tick returns immediately while checking is true.
  blockFp = true
  const firstTick = controller.tick()
  await new Promise(resolve => setTimeout(resolve, 0))
  const secondTick = controller.tick()
  resolveFp('fp-base')
  await Promise.all([firstTick, secondTick])
  blockFp = false

  // Active request becoming active mid-idle prevents onIdle; clear failure recovers.
  const res = makeResponse()
  controller.track(res)
  failClear = true
  controller.shutdown()
  controller.shutdown()
  assert.equal(drainCalls, 1)
  assert.equal(controller.isDraining(), true)

  res.emit('close')
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(controller.health().source, 'unavailable')
  assert.equal(idleCalls, 0)

  failClear = false
  controller.shutdown()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(idleCalls, 1)
})

test('createBalancerRefresh aborts idle if a request arrives during clear and runs timer callback', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-refresh-runtime-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  setPath('socket-tool-cache-dir', dir)
  t.after(() => clearPath('socket-tool-cache-dir'))

  let fpCalls = 0
  let idleCalls = 0
  let trackDuringIdleFp = false
  const reqWhileFp = makeResponse()
  const reqWhileClear = makeResponse()

  const controller = await createBalancerRefresh({
    clear: async () => {
      controller.track(reqWhileClear)
    },
    fingerprint: async () => {
      fpCalls += 1
      if (trackDuringIdleFp) {
        trackDuringIdleFp = false
        controller.track(reqWhileFp)
      }
      return fpCalls === 1 ? 'fp-0' : 'fp-1'
    },
    intervalMs: 5,
    onIdle: () => {
      idleCalls += 1
    },
    policy: 'auto',
    request: async () => false,
    supervised: true,
    validate: async () => true,
  })

  // Start a request so idle() waits, then arm trackDuringIdleFp for idle()'s own fingerprint() check.
  const holdReq = makeResponse()
  controller.track(holdReq)
  await controller.tick()
  await controller.tick()
  trackDuringIdleFp = true
  holdReq.emit('finish')
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(idleCalls, 0)

  // Finish reqWhileFp -> enters clear(), where reqWhileClear arrives mid-clear.
  reqWhileFp.emit('finish')
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(idleCalls, 0)

  // Run start() timer briefly on a fresh controller so interval callback fires tick().
  let timerTicks = 0
  const timerController = await createBalancerRefresh({
    fingerprint: async () => {
      timerTicks += 1
      return 'fp-timer'
    },
    intervalMs: 5,
    onIdle: () => {},
    policy: 'notify',
    request: async () => false,
    supervised: true,
  })
  timerController.start()
  await new Promise(resolve => setTimeout(resolve, 25))
  timerController.stop()
  assert.equal(timerTicks >= 2, true)

  // Default fingerprint/request/clear work against real source tree and temp state dir.
  const cleanController = await createBalancerRefresh({
    onIdle: () => {
      idleCalls += 1
    },
    policy: 'notify',
    supervised: true,
  })
  cleanController.shutdown()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(idleCalls, 1)
})
