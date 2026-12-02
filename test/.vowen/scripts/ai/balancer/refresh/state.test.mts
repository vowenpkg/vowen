import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { mock } from 'node:test'

import {
  balancerRefreshRequestPath,
  clearBalancerRefreshRequest,
  hasBalancerRefreshRequest,
  readBalancerRefreshHealth,
  writeBalancerRefreshRequest,
} from '../../../../../../.vowen/scripts/ai/balancer/refresh/state.mts'
import type { BalancerRefreshHealth } from '../../../../../../.vowen/scripts/ai/balancer/refresh/state.mts'
import {
  clearPath,
  setPath,
} from '../../../../../../.vowen/scripts/paths/runtime.mts'

const INSTANCE = '11111111-2222-3333-4444-555555555555'
const FINGERPRINT = 'a'.repeat(64)

function makeHealth(
  overrides: Partial<BalancerRefreshHealth> = {},
): BalancerRefreshHealth {
  return {
    activeRequests: 0,
    fingerprint: FINGERPRINT,
    instance: INSTANCE,
    pending: false,
    pid: 4242,
    policy: 'notify',
    source: 'current',
    supervised: true,
    ...overrides,
  }
}

test('balancerRefreshRequestPath validates instance id and supports root or default VowenDir', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-refresh-state-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.throws(
    () => balancerRefreshRequestPath('not-a-uuid', { root: dir }),
    /Invalid balancer instance identifier/,
  )
  assert.throws(
    () =>
      balancerRefreshRequestPath('AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE', {
        root: dir,
      }),
    /Invalid balancer instance identifier/,
  )

  assert.equal(
    balancerRefreshRequestPath(INSTANCE, { root: dir }),
    path.join(dir, 'run', 'ai-balancer', `${INSTANCE}.refresh.json`),
  )

  setPath('socket-tool-cache-dir', dir)
  t.after(() => clearPath('socket-tool-cache-dir'))
  assert.equal(
    balancerRefreshRequestPath(INSTANCE),
    path.join(dir, 'run', 'ai-balancer', `${INSTANCE}.refresh.json`),
  )
})

test('writeBalancerRefreshRequest, hasBalancerRefreshRequest, and clearBalancerRefreshRequest manage request files', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-refresh-state-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const health = makeHealth()
  const requestFile = balancerRefreshRequestPath(INSTANCE, { root: dir })

  assert.equal(await hasBalancerRefreshRequest(health, { root: dir }), false)

  await writeBalancerRefreshRequest(health, { root: dir })
  assert.equal(existsSync(requestFile), true)
  assert.deepEqual(JSON.parse(readFileSync(requestFile, 'utf8')), {
    fingerprint: FINGERPRINT,
    instance: INSTANCE,
    pid: 4242,
  })

  assert.equal(await hasBalancerRefreshRequest(health, { root: dir }), true)
  assert.equal(
    await hasBalancerRefreshRequest(makeHealth({ pid: 9999 }), { root: dir }),
    false,
  )
  assert.equal(
    await hasBalancerRefreshRequest(
      makeHealth({ fingerprint: 'b'.repeat(64) }),
      { root: dir },
    ),
    false,
  )
  assert.equal(
    await hasBalancerRefreshRequest(
      makeHealth({ instance: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }),
      { root: dir },
    ),
    false,
  )

  await clearBalancerRefreshRequest(INSTANCE, { root: dir })
  assert.equal(existsSync(requestFile), false)

  // Also cover default root resolution via setPath('socket-tool-cache-dir').
  setPath('socket-tool-cache-dir', dir)
  t.after(() => clearPath('socket-tool-cache-dir'))
  await writeBalancerRefreshRequest(health)
  assert.equal(await hasBalancerRefreshRequest(health), true)
  await clearBalancerRefreshRequest(INSTANCE)
  assert.equal(existsSync(requestFile), false)
})

test('readBalancerRefreshHealth validates response status, payload shape, and fetch errors', async t => {
  const valid = makeHealth()
  let nextResult: () => Promise<Response> = async () =>
    Response.json({ refresh: valid })
  const seenUrls: string[] = []

  const fetchMock = mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request) => {
      seenUrls.push(String(input))
      return nextResult()
    },
  )
  t.after(() => fetchMock.mock.restore())

  assert.deepEqual(await readBalancerRefreshHealth(), valid)
  assert.equal(seenUrls[0], 'http://localhost:7778/health')

  assert.deepEqual(await readBalancerRefreshHealth({ port: 8889 }), valid)
  assert.equal(seenUrls[1], 'http://localhost:8889/health')

  nextResult = async () => new Response('down', { status: 503 })
  assert.equal(await readBalancerRefreshHealth(), undefined)

  nextResult = async () => Response.json({})
  assert.equal(await readBalancerRefreshHealth(), undefined)

  nextResult = async () =>
    Response.json({ refresh: { ...valid, instance: 'bad' } })
  assert.equal(await readBalancerRefreshHealth(), undefined)

  nextResult = async () =>
    Response.json({ refresh: { ...valid, fingerprint: 'short' } })
  assert.equal(await readBalancerRefreshHealth(), undefined)

  nextResult = async () => Response.json({ refresh: { ...valid, pid: 0 } })
  assert.equal(await readBalancerRefreshHealth(), undefined)

  nextResult = async () => Response.json({ refresh: { ...valid, pid: 1.5 } })
  assert.equal(await readBalancerRefreshHealth(), undefined)

  nextResult = async () =>
    Response.json({ refresh: { ...valid, pending: 'yes' } })
  assert.equal(await readBalancerRefreshHealth(), undefined)

  nextResult = async () =>
    Response.json({ refresh: { ...valid, supervised: 1 } })
  assert.equal(await readBalancerRefreshHealth(), undefined)

  nextResult = async () => {
    throw new Error('ECONNREFUSED')
  }
  assert.equal(await readBalancerRefreshHealth(), undefined)
})
