import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  parsePurlRecords,
  VowenApiClient,
} from '../../../../../../.vowen/scripts/registry/npm/scan/api-client.mts'

test('parsePurlRecords handles empty, JSON, and NDJSON inputs', () => {
  assert.deepEqual(parsePurlRecords('   \n  '), [])
  assert.deepEqual(parsePurlRecords('[{"name":"a"}]'), [{ name: 'a' }])
  assert.deepEqual(parsePurlRecords('{"name":"b"}'), [{ name: 'b' }])
  assert.deepEqual(parsePurlRecords('{"name":"c"}\r\n\r\n{"name":"d"}\n'), [
    { name: 'c' },
    { name: 'd' },
  ])
  assert.throws(() => parsePurlRecords('{"name":'), SyntaxError)
})

test('VowenApiClient validates tokens and options', () => {
  assert.throws(
    () => new VowenApiClient('  \t\n '),
    /Socket API token is required\./u,
  )
  assert.throws(
    () => new VowenApiClient('a'.repeat(1025)),
    /Socket API token is invalid\./u,
  )
  assert.throws(
    () => new VowenApiClient('tok\nen'),
    /Socket API token is invalid\./u,
  )
  assert.throws(
    () => new VowenApiClient('tok\ren'),
    /Socket API token is invalid\./u,
  )
  const client = new VowenApiClient('  my-token  ', { timeoutMs: 5000 })
  assert.ok(client instanceof VowenApiClient)
})

test('VowenApiClient JSON endpoints handle success, empty body, HTTP errors, and thrown errors', async () => {
  const calls: Array<{
    url: string
    method: string | undefined
    auth: string | null
  }> = []
  let mode: 'json' | 'empty' | 'http-error' | 'throw-error' | 'throw-string' =
    'json'

  const client = new VowenApiClient('secret-token', {
    fetch: async (input, init) => {
      calls.push({
        url: String(input),
        method: init?.method,
        auth: new Headers(init?.headers).get('authorization'),
      })
      if (mode === 'empty') {
        return new Response('', { status: 200 })
      }
      if (mode === 'http-error') {
        return new Response('x'.repeat(2500), { status: 502 })
      }
      if (mode === 'throw-error') {
        throw new Error('socket closed')
      }
      if (mode === 'throw-string') {
        throw 'non-error failure'
      }
      return Response.json({ ok: true })
    },
  })

  const quota = await client.getQuota()
  assert.deepEqual(quota, { success: true, status: 200, data: { ok: true } })

  const orgs = await client.listOrganizations()
  assert.deepEqual(orgs, { success: true, status: 200, data: { ok: true } })

  mode = 'empty'
  assert.deepEqual(await client.getQuota(), {
    success: true,
    status: 200,
    data: undefined,
  })

  mode = 'http-error'
  const httpErr = await client.getQuota()
  assert.equal(httpErr.success, false)
  assert.equal(httpErr.status, 502)
  assert.equal(httpErr.error?.length, 2000)

  mode = 'throw-error'
  assert.deepEqual(await client.getQuota(), {
    success: false,
    error: 'socket closed',
  })

  mode = 'throw-string'
  assert.deepEqual(await client.getQuota(), {
    success: false,
    error: 'non-error failure',
  })

  const expectedAuth = `Basic ${Buffer.from('secret-token:').toString('base64')}`
  assert.equal(calls[0]?.url, 'https://api.socket.dev/v0/quota')
  assert.equal(calls[0]?.method, 'GET')
  assert.equal(calls[0]?.auth, expectedAuth)
  assert.equal(calls[1]?.url, 'https://api.socket.dev/v0/organizations')
})

test('VowenApiClient batchPackageFetch handles success, HTTP errors, and thrown errors', async () => {
  let mode: 'ok' | 'http-error' | 'throw-error' | 'throw-string' = 'ok'
  let capturedUrl = ''
  let capturedInit: RequestInit | undefined

  const client = new VowenApiClient('secret-token', {
    fetch: async (input, init) => {
      capturedUrl = String(input)
      capturedInit = init
      if (mode === 'http-error') {
        return new Response('y'.repeat(2200), { status: 400 })
      }
      if (mode === 'throw-error') {
        throw new Error('batch timeout')
      }
      if (mode === 'throw-string') {
        throw 42
      }
      return new Response('{"id":1}\n{"id":2}\n', { status: 200 })
    },
  })

  const ok = await client.batchPackageFetch(
    { components: [{ purl: 'pkg:npm/a@1.0.0' }] },
    { alerts: true, compact: 'yes' },
  )
  assert.equal(
    capturedUrl,
    'https://purl-api.socket.dev/batch?alerts=true&compact=yes',
  )
  assert.equal(capturedInit?.method, 'POST')
  assert.deepEqual(ok, {
    success: true,
    status: 200,
    data: [{ id: 1 }, { id: 2 }],
  })

  mode = 'http-error'
  const errResp = await client.batchPackageFetch({})
  assert.equal(errResp.success, false)
  assert.equal(errResp.status, 400)
  assert.equal(errResp.error?.length, 2000)

  mode = 'throw-error'
  assert.deepEqual(await client.batchPackageFetch({}), {
    success: false,
    error: 'batch timeout',
  })

  mode = 'throw-string'
  assert.deepEqual(await client.batchPackageFetch({}), {
    success: false,
    error: '42',
  })
})

test('VowenApiClient createOrgFullScanFromArchive uploads multipart archive with query params', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-api-client-scan-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const archivePath = path.join(dir, 'pkg.tgz')
  writeFileSync(archivePath, 'tarball-bytes')

  let capturedUrl = ''
  let capturedInit: RequestInit | undefined
  const client = new VowenApiClient('secret-token', {
    fetch: async (input, init) => {
      capturedUrl = String(input)
      capturedInit = init
      return Response.json({ id: 'scan-123' }, { status: 201 })
    },
  })

  const result = await client.createOrgFullScanFromArchive(
    'my/org',
    archivePath,
    { repo: 'vowen', tmp: false },
  )
  assert.deepEqual(result, {
    success: true,
    status: 201,
    data: { id: 'scan-123' },
  })
  assert.equal(
    capturedUrl,
    'https://api.socket.dev/v0/orgs/my%2Forg/full-scans/archive?repo=vowen&tmp=false',
  )
  assert.equal(capturedInit?.method, 'POST')
  assert.ok(capturedInit?.body instanceof FormData)

  const noQueryResult = await client.createOrgFullScanFromArchive(
    'myorg',
    archivePath,
  )
  assert.equal(noQueryResult.success, true)
  assert.equal(
    capturedUrl,
    'https://api.socket.dev/v0/orgs/myorg/full-scans/archive',
  )
})

test('VowenApiClient streamFullScan handles stream, null body, HTTP errors, and thrown errors', async () => {
  let mode:
    | 'stream'
    | 'empty-body'
    | 'http-error'
    | 'throw-error'
    | 'throw-string' = 'stream'
  let capturedUrl = ''

  const client = new VowenApiClient('secret-token', {
    fetch: async input => {
      capturedUrl = String(input)
      if (mode === 'empty-body') {
        return new Response(null, { status: 204 })
      }
      if (mode === 'http-error') {
        return new Response('scan not found', { status: 404 })
      }
      if (mode === 'throw-error') {
        throw new Error('stream aborted')
      }
      if (mode === 'throw-string') {
        throw 'stream string err'
      }
      return new Response('line1\nline2\n', { status: 200 })
    },
  })

  const streamed = await client.streamFullScan('my/org', 'scan/1')
  assert.equal(
    capturedUrl,
    'https://api.socket.dev/v0/orgs/my%2Forg/full-scans/scan%2F1',
  )
  assert.equal(streamed.success, true)
  assert.equal(streamed.status, 200)
  const chunks: Buffer[] = []
  assert.ok(streamed.data?.rawResponse)
  for await (const chunk of streamed.data.rawResponse) {
    chunks.push(Buffer.from(chunk))
  }
  assert.equal(Buffer.concat(chunks).toString('utf8'), 'line1\nline2\n')

  mode = 'empty-body'
  const emptyBody = await client.streamFullScan('org', 'scan')
  assert.deepEqual(emptyBody, {
    success: true,
    status: 204,
    data: { rawResponse: undefined },
  })

  mode = 'http-error'
  assert.deepEqual(await client.streamFullScan('org', 'scan'), {
    success: false,
    status: 404,
    error: 'scan not found',
  })

  mode = 'throw-error'
  assert.deepEqual(await client.streamFullScan('org', 'scan'), {
    success: false,
    error: 'stream aborted',
  })

  mode = 'throw-string'
  assert.deepEqual(await client.streamFullScan('org', 'scan'), {
    success: false,
    error: 'stream string err',
  })
})
