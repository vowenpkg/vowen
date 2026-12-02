import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { mock } from 'node:test'

import { requestBalancerRefresh } from '../../../../../../.vowen/scripts/ai/balancer/refresh/control.mts'
import { hasBalancerRefreshRequest } from '../../../../../../.vowen/scripts/ai/balancer/refresh/state.mts'
import type { BalancerRefreshHealth } from '../../../../../../.vowen/scripts/ai/balancer/refresh/state.mts'
import {
  clearPath,
  setPath,
} from '../../../../../../.vowen/scripts/paths/runtime.mts'

const INSTANCE_A = '11111111-2222-3333-4444-555555555555'
const INSTANCE_B = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const FINGERPRINT = 'f'.repeat(64)

function makeHealth(
  overrides: Partial<BalancerRefreshHealth> = {},
): BalancerRefreshHealth {
  return {
    activeRequests: 0,
    fingerprint: FINGERPRINT,
    instance: INSTANCE_A,
    pending: false,
    pid: 1001,
    policy: 'notify',
    source: 'current',
    supervised: true,
    ...overrides,
  }
}

test('requestBalancerRefresh returns unavailable when health is missing or unsupervised', async () => {
  const missing = await requestBalancerRefresh({
    read: async () => undefined,
    supervised: async () => true,
  })
  assert.equal(missing.status, 'unavailable')
  assert.match(missing.message, /does not advertise safe refresh/)

  const flagFalse = await requestBalancerRefresh({
    read: async () => makeHealth({ supervised: false }),
    supervised: async () => true,
  })
  assert.equal(flagFalse.status, 'unavailable')
  assert.match(flagFalse.message, /not owned by an active supervisor/)

  const supervisorFalse = await requestBalancerRefresh({
    read: async () => makeHealth({ supervised: true }),
    supervised: async () => false,
  })
  assert.equal(supervisorFalse.status, 'unavailable')
  assert.match(supervisorFalse.message, /not owned by an active supervisor/)
})

test('requestBalancerRefresh writes request and returns refreshed once healthy replacement answers', async () => {
  const before = makeHealth({ instance: INSTANCE_A, pid: 1001 })
  const written: BalancerRefreshHealth[] = []
  const polls: Array<BalancerRefreshHealth | undefined> = [
    before,
    undefined,
    makeHealth({ instance: INSTANCE_B, pid: 1002, source: 'available' }),
    makeHealth({ instance: INSTANCE_B, pid: 1002, pending: true }),
    makeHealth({ instance: INSTANCE_B, pid: 1002, supervised: false }),
    makeHealth({ instance: INSTANCE_B, pid: 9999, supervised: true }),
    makeHealth({ instance: INSTANCE_B, pid: 2002, supervised: true }),
  ]

  const result = await requestBalancerRefresh({
    pollMs: 1,
    read: async () => polls.shift(),
    supervised: async pid => pid !== 9999,
    waitMs: 500,
    write: async health => {
      written.push(health)
    },
  })

  assert.equal(written.length, 1)
  assert.equal(written[0]?.instance, INSTANCE_A)
  assert.equal(result.status, 'refreshed')
  assert.match(result.message, /replacement process 2002 loaded/)
})

test('requestBalancerRefresh returns pending when deadline expires before replacement appears', async () => {
  const before = makeHealth({ instance: INSTANCE_A, pid: 1001 })
  let wrote = false

  const result = await requestBalancerRefresh({
    pollMs: 2,
    read: async () => before,
    supervised: async () => true,
    waitMs: 5,
    write: async () => {
      wrote = true
    },
  })

  assert.equal(wrote, true)
  assert.equal(result.status, 'pending')
  assert.match(result.message, /No active stream was terminated/)
})

test('requestBalancerRefresh defaults to readBalancerRefreshHealth and writeBalancerRefreshRequest', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-refresh-control-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  setPath('socket-tool-cache-dir', dir)
  t.after(() => clearPath('socket-tool-cache-dir'))

  const before = makeHealth({ instance: INSTANCE_A, pid: 1001 })
  const after = makeHealth({ instance: INSTANCE_B, pid: 2002 })
  let calls = 0
  const fetchMock = mock.method(globalThis, 'fetch', async () => {
    calls += 1
    return Response.json({ refresh: calls === 1 ? before : after })
  })
  t.after(() => fetchMock.mock.restore())

  const result = await requestBalancerRefresh({
    pollMs: 1,
    supervised: async () => true,
    waitMs: 500,
  })

  assert.equal(result.status, 'refreshed')
  assert.equal(await hasBalancerRefreshRequest(before, { root: dir }), true)
})
