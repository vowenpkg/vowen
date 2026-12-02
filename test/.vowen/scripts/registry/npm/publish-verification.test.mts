import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { registerHooks } from 'node:module'
import { Readable } from 'node:stream'
import test from 'node:test'

import { HttpResponseError } from '../../../../../.vowen/scripts/http-request.mts'
import type { RegistryVersionInfo } from '../../../../../.vowen/scripts/registry/npm/registry.mts'

interface HttpMockState {
  calls: Array<{ url: string; options: Record<string, unknown> }>
  handler: (url: string, options: Record<string, unknown>) => Promise<unknown>
}

const MOCK_KEY = Symbol.for('vowen.test.publishVerificationMocks')
const mockState: HttpMockState = {
  calls: [],
  handler: async () => {
    throw new Error('unmocked httpRequest')
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const realHttpRequestUrl = new URL(
  '../../../../../.vowen/scripts/http-request.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:publish-verification-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { HttpResponseError } from ${JSON.stringify(realHttpRequestUrl)}
          const state = globalThis[Symbol.for('vowen.test.publishVerificationMocks')]
          export function httpRequest(url, options = {}) {
            state.calls.push({ url, options })
            return state.handler(url, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../../http-request.mts' &&
      context.parentURL?.endsWith('/publish-verification.mts')
    ) {
      return {
        shortCircuit: true,
        url: 'mock:publish-verification-http-request',
      }
    }
    return nextResolve(specifier, context)
  },
})

const { verifyNpmPublishedArtifact } =
  await import('../../../../../.vowen/scripts/registry/npm/publish-verification.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function digestsFor(bytes: Buffer) {
  return {
    sha1: crypto.createHash('sha1').update(bytes).digest('hex'),
    sha512: crypto.createHash('sha512').update(bytes).digest('base64'),
  }
}

function makeHttpError(status: number, withDestroySpy = true) {
  let destroyed = false
  const rawResponse = withDestroySpy
    ? {
        destroy() {
          destroyed = true
        },
      }
    : undefined
  const error = new HttpResponseError({
    arrayBuffer: () => new ArrayBuffer(0),
    body: Buffer.alloc(0),
    headers: {},
    json: () => ({}),
    ok: false,
    rawResponse: rawResponse as never,
    status,
    statusText: `Status ${status}`,
    text: () => '',
  })
  return {
    error,
    wasDestroyed: () => destroyed,
  }
}

const VALID_TARBALL_URL = 'https://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz'

test('returns pending when target version is not yet in packument', async () => {
  const result = await verifyNpmPublishedArtifact({
    fetchVersions: async () => ({}),
    name: 'pkg',
    sha1: 'abc',
    sha512: 'def',
    version: '1.0.0',
  })
  assert.deepEqual(result, { kind: 'pending' })
})

test('returns mismatch when packument shasum or integrity differs', async () => {
  const payload = Buffer.from('tarball-bytes')
  const { sha1, sha512 } = digestsFor(payload)

  const badSha1 = await verifyNpmPublishedArtifact({
    fetchVersions: async () => ({
      '1.0.0': {
        integrity: `sha512-${sha512}`,
        shasum: 'different-sha1',
        tarball: VALID_TARBALL_URL,
      },
    }),
    name: 'pkg',
    sha1,
    sha512,
    version: '1.0.0',
  })
  assert.equal(badSha1.kind, 'mismatch')
  assert.match(badSha1.detail, /packument digests.*differ/)

  const badIntegrity = await verifyNpmPublishedArtifact({
    fetchVersions: async () => ({
      '1.0.0': {
        integrity: 'sha512-different',
        shasum: sha1,
        tarball: VALID_TARBALL_URL,
      },
    }),
    name: 'pkg',
    sha1,
    sha512,
    version: '1.0.0',
  })
  assert.equal(badIntegrity.kind, 'mismatch')
  assert.match(badIntegrity.detail, /packument digests.*differ/)
})

test('validates tarball URL presence, syntax, and registry.npmjs.org constraints', async () => {
  const payload = Buffer.from('tarball-bytes')
  const { sha1, sha512 } = digestsFor(payload)

  const cases: Array<{ tarball: string | undefined; expected: RegExp }> = [
    { tarball: undefined, expected: /has no tarball URL/ },
    { tarball: '', expected: /has no tarball URL/ },
    { tarball: 'not a valid url', expected: /invalid tarball URL/ },
    {
      tarball: 'http://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz',
      expected: /outside registry\.npmjs\.org/,
    },
    {
      tarball: 'https://evil.example/pkg/-/pkg-1.0.0.tgz',
      expected: /outside registry\.npmjs\.org/,
    },
    {
      tarball: 'https://user@registry.npmjs.org/pkg/-/pkg-1.0.0.tgz',
      expected: /outside registry\.npmjs\.org/,
    },
    {
      tarball: 'https://:pass@registry.npmjs.org/pkg/-/pkg-1.0.0.tgz',
      expected: /outside registry\.npmjs\.org/,
    },
    {
      tarball: 'https://registry.npmjs.org:8443/pkg/-/pkg-1.0.0.tgz',
      expected: /outside registry\.npmjs\.org/,
    },
    {
      tarball: 'https://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz#frag',
      expected: /outside registry\.npmjs\.org/,
    },
  ]

  for (const entry of cases) {
    const versionInfo: RegistryVersionInfo = {
      integrity: `sha512-${sha512}`,
      shasum: sha1,
      tarball: entry.tarball,
    }
    const result = await verifyNpmPublishedArtifact({
      fetchVersions: async () => ({ '1.0.0': versionInfo }),
      name: 'pkg',
      sha1,
      sha512,
      version: '1.0.0',
    })
    assert.equal(result.kind, 'mismatch')
    assert.match(result.detail, entry.expected)
  }
})

test('maps transient HTTP errors and network errors to pending, and 4xx to mismatch', async () => {
  const payload = Buffer.from('tarball-bytes')
  const { sha1, sha512 } = digestsFor(payload)
  const fetchVersions = async () => ({
    '1.0.0': {
      integrity: `sha512-${sha512}`,
      shasum: sha1,
      tarball: VALID_TARBALL_URL,
    },
  })

  for (const status of [404, 408, 429, 500, 503]) {
    const { error, wasDestroyed } = makeHttpError(status, status !== 503)
    mockState.handler = async () => {
      throw error
    }
    const result = await verifyNpmPublishedArtifact({
      fetchVersions,
      name: 'pkg',
      sha1,
      sha512,
      version: '1.0.0',
    })
    assert.deepEqual(result, { kind: 'pending' })
    assert.equal(wasDestroyed(), status !== 503)
  }

  const { error: error403, wasDestroyed: destroyed403 } = makeHttpError(403)
  mockState.handler = async () => {
    throw error403
  }
  const forbidden = await verifyNpmPublishedArtifact({
    fetchVersions,
    name: 'pkg',
    sha1,
    sha512,
    version: '1.0.0',
  })
  assert.deepEqual(forbidden, {
    detail: 'public npm tarball request returned HTTP 403',
    kind: 'mismatch',
  })
  assert.equal(destroyed403(), true)

  mockState.handler = async () => {
    throw new Error('ECONNRESET')
  }
  const networkErr = await verifyNpmPublishedArtifact({
    fetchVersions,
    name: 'pkg',
    sha1,
    sha512,
    version: '1.0.0',
  })
  assert.deepEqual(networkErr, { kind: 'pending' })
})

test('handles missing stream, oversize content-length, oversize stream, and stream errors', async () => {
  const payload = Buffer.from('tarball-bytes')
  const { sha1, sha512 } = digestsFor(payload)
  const fetchVersions = async () => ({
    '1.0.0': {
      integrity: `sha512-${sha512}`,
      shasum: sha1,
      tarball: VALID_TARBALL_URL,
    },
  })

  mockState.handler = async () => ({ headers: {}, rawResponse: undefined })
  assert.deepEqual(
    await verifyNpmPublishedArtifact({
      fetchVersions,
      name: 'pkg',
      sha1,
      sha512,
      version: '1.0.0',
    }),
    {
      detail: 'public npm tarball response did not expose a byte stream',
      kind: 'mismatch',
    },
  )

  let headerDestroyed = false
  mockState.handler = async () => ({
    headers: { 'content-length': '100000001' },
    rawResponse: {
      destroy() {
        headerDestroyed = true
      },
    },
  })
  assert.deepEqual(
    await verifyNpmPublishedArtifact({
      fetchVersions,
      name: 'pkg',
      sha1,
      sha512,
      version: '1.0.0',
    }),
    {
      detail: 'public npm tarball exceeds the verification size limit',
      kind: 'mismatch',
    },
  )
  assert.equal(headerDestroyed, true)

  let streamDestroyed = false
  mockState.handler = async () => ({
    headers: {},
    rawResponse: {
      destroy() {
        streamDestroyed = true
      },
      async *[Symbol.asyncIterator]() {
        yield Buffer.alloc(60_000_000)
        yield Buffer.alloc(40_000_001)
      },
    },
  })
  assert.deepEqual(
    await verifyNpmPublishedArtifact({
      fetchVersions,
      name: 'pkg',
      sha1,
      sha512,
      version: '1.0.0',
    }),
    {
      detail: 'public npm tarball exceeds the verification size limit',
      kind: 'mismatch',
    },
  )
  assert.equal(streamDestroyed, true)

  mockState.handler = async () => ({
    headers: {},
    rawResponse: {
      async *[Symbol.asyncIterator]() {
        yield Buffer.from('partial')
        throw new Error('stream reset')
      },
    },
  })
  assert.deepEqual(
    await verifyNpmPublishedArtifact({
      fetchVersions,
      name: 'pkg',
      sha1,
      sha512,
      version: '1.0.0',
    }),
    { kind: 'pending' },
  )
})

test('verifies matching tarball bytes and rejects mismatched downloaded bytes', async () => {
  const part1 = Buffer.from('hello-')
  const part2 = new Uint8Array(Buffer.from('tarball'))
  const full = Buffer.concat([part1, Buffer.from(part2)])
  const { sha1, sha512 } = digestsFor(full)
  const fetchVersions = async () => ({
    '1.0.0': {
      integrity: `sha512-${sha512}`,
      shasum: sha1,
      tarball: VALID_TARBALL_URL,
    },
  })

  mockState.calls = []
  mockState.handler = async () => ({
    headers: { 'content-length': String(full.byteLength) },
    rawResponse: Readable.from([part1, part2], { objectMode: true }),
  })
  const verified = await verifyNpmPublishedArtifact({
    fetchVersions,
    name: 'pkg',
    sha1,
    sha512,
    version: '1.0.0',
  })
  assert.deepEqual(verified, { kind: 'verified' })
  assert.equal(mockState.calls[0]?.url, VALID_TARBALL_URL)
  assert.deepEqual(mockState.calls[0]?.options, {
    followRedirects: false,
    retries: 0,
    stream: true,
    timeout: 30_000,
    throwOnError: true,
  })

  mockState.handler = async () => ({
    headers: {},
    rawResponse: Readable.from([Buffer.from('tampered-bytes')]),
  })
  const mismatch = await verifyNpmPublishedArtifact({
    fetchVersions,
    name: 'pkg',
    sha1,
    sha512,
    version: '1.0.0',
  })
  assert.deepEqual(mismatch, {
    detail: 'public tarball bytes for pkg@1.0.0 differ from the staged tarball',
    kind: 'mismatch',
  })
})
