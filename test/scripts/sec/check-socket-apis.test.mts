import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SOCKET_PROBE_STATES,
  buildEndpointSpecs,
  main,
  probeSocketApis,
  scriptMeta,
} from '../../../scripts/sec/check-socket-apis.mts'

test('check-socket-apis scriptMeta declares describe, help, json, intents, and replaces', () => {
  assert.ok(scriptMeta.describe)
  assert.ok(scriptMeta.help)
  assert.equal(scriptMeta.json, 'native')
  assert.ok(scriptMeta.intents?.length)
  assert.ok(scriptMeta.replaces?.length)
})

test('buildEndpointSpecs covers filter, checks, and batch endpoints with exact API schemas', () => {
  const specs = buildEndpointSpecs('pkg:npm/lodash@4.17.21')
  assert.deepEqual(
    specs.map(s => s.id),
    ['malware-filter', 'malware-checks', 'batch'],
  )
  assert.equal(specs[0]?.method, 'GET')
  assert.equal(specs[0]?.body, undefined)
  assert.equal(specs[1]?.method, 'POST')
  assert.deepEqual(JSON.parse(specs[1]?.body ?? '{}'), {
    packages: [{ purl: 'pkg:npm/lodash@4.17.21' }],
  })
  assert.equal(specs[2]?.method, 'POST')
  assert.deepEqual(JSON.parse(specs[2]?.body ?? '{}'), {
    components: [{ purl: 'pkg:npm/lodash@4.17.21' }],
  })
})

test('probeSocketApis reports healthy when all 3 endpoints return 200', async () => {
  const fakeFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  const report = await probeSocketApis({ fetchImpl: fakeFetch })
  assert.equal(report.ok, true)
  assert.equal(report.state, SOCKET_PROBE_STATES.HEALTHY)
  assert.equal(report.endpoints.length, 3)
  assert.ok(report.endpoints.every(ep => ep.ok && ep.status === 200))
})

test('probeSocketApis reports degraded when one endpoint fails with 503', async () => {
  const fakeFetch: typeof fetch = async url => {
    if (String(url).includes('/malware/checks')) {
      return new Response('unavailable', { status: 503 })
    }
    return new Response('{}', { status: 200 })
  }
  const report = await probeSocketApis({ fetchImpl: fakeFetch })
  assert.equal(report.ok, false)
  assert.equal(report.state, SOCKET_PROBE_STATES.DEGRADED)
  assert.equal(
    report.endpoints.find(ep => ep.id === 'malware-checks')?.status,
    503,
  )
})

test('probeSocketApis reports unreachable when network throws', async () => {
  const fakeFetch: typeof fetch = async () => {
    throw new Error('ECONNREFUSED')
  }
  const report = await probeSocketApis({ fetchImpl: fakeFetch })
  assert.equal(report.ok, false)
  assert.equal(report.state, SOCKET_PROBE_STATES.UNREACHABLE)
  assert.ok(report.endpoints.every(ep => !ep.ok && ep.status === null))
})

test('main returns 0 on healthy probe and 1 on degraded probe', async () => {
  const okCode = await main(
    ['--json'],
    async () => new Response('{}', { status: 200 }),
  )
  assert.equal(okCode, 0)
  const failCode = await main(
    ['--json'],
    async () => new Response('err', { status: 500 }),
  )
  assert.equal(failCode, 1)
})
