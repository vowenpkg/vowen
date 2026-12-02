import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  parsePurlRecords,
  VowenApiClient,
} from '../../../../../.vowen/scripts/registry/npm/scan/api-client.mts'
import { acquireVowenScanToken } from '../../../../../.vowen/scripts/registry/npm/scan/run.mts'

test('acquireVowenScanToken is exported and reads the canonical Socket token', async () => {
  assert.equal(
    await acquireVowenScanToken({
      env: { SOCKET_API_TOKEN: 'fixture-token' },
      interactive: false,
    }),
    'fixture-token',
  )
})

test('parsePurlRecords accepts JSON and newline-delimited responses', () => {
  assert.deepEqual(parsePurlRecords('[{"name":"one"}]'), [{ name: 'one' }])
  assert.deepEqual(parsePurlRecords('{"name":"one"}'), [{ name: 'one' }])
  assert.deepEqual(parsePurlRecords('{"name":"one"}\n{"name":"two"}\n'), [
    { name: 'one' },
    { name: 'two' },
  ])
  assert.deepEqual(parsePurlRecords(''), [])
})

test('VowenApiClient uses Socket API Basic auth and reads quota and orgs', async () => {
  const calls: Array<{ url: string; authorization: string | null }> = []
  const client = new VowenApiClient('secret-token', {
    fetch: async (input, init) => {
      calls.push({
        url: String(input),
        authorization: new Headers(init?.headers).get('authorization'),
      })
      return Response.json(
        calls.length === 1
          ? { quota: 10 }
          : { organizations: { one: { slug: 'one' } } },
      )
    },
  })

  assert.equal((await client.getQuota()).success, true)
  assert.deepEqual(await client.listOrganizations(), {
    success: true,
    status: 200,
    data: { organizations: { one: { slug: 'one' } } },
  })
  assert.deepEqual(calls, [
    {
      url: 'https://api.socket.dev/v0/quota',
      authorization: `Basic ${Buffer.from('secret-token:').toString('base64')}`,
    },
    {
      url: 'https://api.socket.dev/v0/organizations',
      authorization: `Basic ${Buffer.from('secret-token:').toString('base64')}`,
    },
  ])
})

test('VowenApiClient rejects invalid tokens and returns API error responses', async () => {
  assert.throws(() => new VowenApiClient(' \n '), /token is required/u)
  assert.throws(
    () => new VowenApiClient('token\ninjected'),
    /token is invalid/u,
  )
  const client = new VowenApiClient('secret-token', {
    fetch: async () => new Response('rate limited', { status: 429 }),
  })
  assert.deepEqual(await client.getQuota(), {
    success: false,
    status: 429,
    error: 'rate limited',
  })
})

test('VowenApiClient reads PURL batch NDJSON with Socket API auth', async () => {
  let request: RequestInit | undefined
  let url = ''
  const client = new VowenApiClient('secret-token', {
    fetch: async (input, init) => {
      url = String(input)
      request = init
      return new Response('{"name":"pkg"}\n{"_type":"summary","value":{}}\n')
    },
  })

  const result = await client.batchPackageFetch(
    { components: [{ purl: 'pkg:npm/example@1.0.0' }] },
    { licensedetails: true },
  )
  assert.equal(url, 'https://purl-api.socket.dev/batch?licensedetails=true')
  assert.equal(
    new Headers(request?.headers).get('authorization'),
    `Basic ${Buffer.from('secret-token:').toString('base64')}`,
  )
  assert.deepEqual(result.data, [
    { name: 'pkg' },
    { _type: 'summary', value: {} },
  ])
})

test('VowenApiClient uploads archives and streams full-scan results', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-api-client-'))
  try {
    const archivePath = path.join(directory, 'package.tgz')
    writeFileSync(archivePath, 'archive bytes')
    const calls: Array<{ url: string; body?: BodyInit | null }> = []
    const client = new VowenApiClient('secret-token', {
      fetch: async (input, init) => {
        calls.push({ url: String(input), body: init?.body })
        if (init?.method === 'POST') {
          return Response.json({ id: 'scan-1' }, { status: 201 })
        }
        return new Response('{"artifacts":[]}\n')
      },
    })

    const created = await client.createOrgFullScanFromArchive(
      'org/slug',
      archivePath,
      { repo: 'staged-publish-gate', tmp: true },
    )
    assert.equal(created.success, true)
    assert.equal(
      calls[0]?.url,
      'https://api.socket.dev/v0/orgs/org%2Fslug/full-scans/archive?repo=staged-publish-gate&tmp=true',
    )
    assert.ok(calls[0]?.body instanceof FormData)
    assert.deepEqual(
      await client.streamFullScan('org/slug', 'scan-1').then(async result => {
        const stream = result.data?.rawResponse
        assert.ok(stream)
        const chunks: Buffer[] = []
        for await (const chunk of stream) chunks.push(Buffer.from(chunk))
        return Buffer.concat(chunks).toString('utf8')
      }),
      '{"artifacts":[]}\n',
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
