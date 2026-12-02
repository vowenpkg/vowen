import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { withEnv } from '../../../../../.vowen/scripts/env/rewire.mts'
import type { HttpResponse } from '../../../../../.vowen/scripts/http-request.mts'
import type { AttestationRead } from '../../../../../.vowen/scripts/registry/npm/provenance.mts'

interface HttpCall {
  options: unknown
  url: string
}

interface AttestationCall {
  name: string
  version: string
}

interface RegistryMockState {
  attestationCalls: AttestationCall[]
  attestationHandler: (
    name: string,
    version: string,
  ) => Promise<AttestationRead>
  httpCalls: HttpCall[]
  httpJsonHandler: (url: string, options: unknown) => Promise<unknown>
}

const MOCK_KEY = Symbol.for('vowen.test.npmRegistryMocks')
const responseTypesUrl = new URL(
  '../../../../../.vowen/scripts/http-request/response-types.mts',
  import.meta.url,
).href

const mockState: RegistryMockState = {
  attestationCalls: [],
  attestationHandler: async () => ({
    detail: 'unprovenanced',
    kind: 'unprovenanced',
  }),
  httpCalls: [],
  httpJsonHandler: async () => ({}),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:registry-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { HttpResponseError } from ${JSON.stringify(responseTypesUrl)}
          const state = globalThis[Symbol.for('vowen.test.npmRegistryMocks')]
          export { HttpResponseError }
          export async function httpJson(url, options) {
            state.httpCalls.push({ url, options })
            return await state.httpJsonHandler(url, options)
          }
        `,
      }
    }
    if (url === 'mock:registry-provenance') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmRegistryMocks')]
          export async function fetchAttestedGitSource(name, version) {
            state.attestationCalls.push({ name, version })
            return await state.attestationHandler(name, version)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/npm/registry.mts')
    ) {
      if (specifier === '../../http-request.mts') {
        return { shortCircuit: true, url: 'mock:registry-http-request' }
      }
      if (specifier === './provenance.mts') {
        return { shortCircuit: true, url: 'mock:registry-provenance' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { HttpResponseError } =
  await import('../../../../../.vowen/scripts/http-request.mts')
const {
  cacheBustedRead,
  classifyPreviousSameMajorNpmSource,
  diagnoseStageConflict,
  diagnoseStagedAuthFailure,
  fetchLatestGitHead,
  fetchLatestPublishedVersion,
  fetchLatestPublishedVersionChecked,
  fetchNpmNightlyVersionChecked,
  fetchPreviousSameMajorNpmSource,
  fetchPublishedState,
  fetchRegistryReleaseState,
  fetchRegistryReleaseStateChecked,
  fetchVersionTrustInfo,
  isAlreadyPublished,
  isPublishedVersionChecked,
  packumentAcceptHeader,
  projectVersionTrustInfo,
} = await import('../../../../../.vowen/scripts/registry/npm/registry.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.httpCalls.length = 0
  mockState.attestationCalls.length = 0
  mockState.httpJsonHandler = async () => ({})
  mockState.attestationHandler = async () => ({
    detail: 'unprovenanced',
    kind: 'unprovenanced',
  })
}

function makeHttpError(
  status: number,
  statusText = 'Error',
): InstanceType<typeof HttpResponseError> {
  const response: HttpResponse = {
    arrayBuffer: () => new ArrayBuffer(0),
    body: Buffer.alloc(0),
    headers: {},
    json: () => ({}),
    ok: false,
    status,
    statusText,
    text: () => '',
  }
  return new HttpResponseError(response)
}

test('cacheBustedRead appends _cb nonce with ? or & and adds no-cache headers', () => {
  assert.deepEqual(
    cacheBustedRead('https://registry.npmjs.org/pkg', 'application/json', 'n1'),
    {
      headers: {
        accept: 'application/json',
        'cache-control': 'no-cache',
        pragma: 'no-cache',
      },
      url: 'https://registry.npmjs.org/pkg?_cb=n1',
    },
  )
  assert.deepEqual(
    cacheBustedRead(
      'https://registry.npmjs.org/pkg?foo=bar',
      'application/vnd.npm.install-v1+json',
      'n2',
    ),
    {
      headers: {
        accept: 'application/vnd.npm.install-v1+json',
        'cache-control': 'no-cache',
        pragma: 'no-cache',
      },
      url: 'https://registry.npmjs.org/pkg?foo=bar&_cb=n2',
    },
  )
  const autoNonce = cacheBustedRead(
    'https://registry.npmjs.org/pkg',
    'application/json',
  )
  assert.match(autoNonce.url, /\?_cb=[0-9a-f-]{36}$/u)
})

test('fetchLatestPublishedVersionChecked and fetchLatestPublishedVersion handle 200, 404, and failures', async () => {
  resetMocks()
  mockState.httpJsonHandler = async () => ({ 'dist-tags': { latest: '1.4.0' } })
  assert.deepEqual(await fetchLatestPublishedVersionChecked('@scope/pkg'), {
    latest: '1.4.0',
    reachable: true,
  })
  assert.match(
    mockState.httpCalls[0]?.url ?? '',
    /^https:\/\/registry\.npmjs\.org\/@scope%2Fpkg\?_cb=/u,
  )
  assert.equal(await fetchLatestPublishedVersion('@scope/pkg'), '1.4.0')

  mockState.httpJsonHandler = async () => ({})
  assert.deepEqual(await fetchLatestPublishedVersionChecked('pkg'), {
    latest: undefined,
    reachable: true,
  })

  mockState.httpJsonHandler = async () => {
    throw makeHttpError(404, 'Not Found')
  }
  assert.deepEqual(await fetchLatestPublishedVersionChecked('pkg'), {
    latest: undefined,
    reachable: true,
  })
  assert.equal(await fetchLatestPublishedVersion('pkg'), undefined)

  mockState.httpJsonHandler = async () => {
    throw makeHttpError(500, 'Internal Server Error')
  }
  assert.deepEqual(await fetchLatestPublishedVersionChecked('pkg'), {
    reachable: false,
  })
  assert.equal(await fetchLatestPublishedVersion('pkg'), undefined)

  mockState.httpJsonHandler = async () => {
    throw new Error('ECONNRESET')
  }
  assert.deepEqual(await fetchLatestPublishedVersionChecked('pkg'), {
    reachable: false,
  })
})

test('fetchNpmNightlyVersionChecked validates nightly tag type and handles errors', async () => {
  resetMocks()
  mockState.httpJsonHandler = async () => ({
    'dist-tags': { nightly: '1.0.0-nightly.1' },
  })
  assert.deepEqual(await fetchNpmNightlyVersionChecked('pkg'), {
    latest: '1.0.0-nightly.1',
    reachable: true,
  })

  mockState.httpJsonHandler = async () => ({ 'dist-tags': {} })
  assert.deepEqual(await fetchNpmNightlyVersionChecked('pkg'), {
    latest: undefined,
    reachable: true,
  })

  mockState.httpJsonHandler = async () => ({ 'dist-tags': { nightly: 123 } })
  assert.deepEqual(await fetchNpmNightlyVersionChecked('pkg'), {
    reachable: false,
  })

  mockState.httpJsonHandler = async () => {
    throw makeHttpError(404, 'Not Found')
  }
  assert.deepEqual(await fetchNpmNightlyVersionChecked('pkg'), {
    latest: undefined,
    reachable: true,
  })

  mockState.httpJsonHandler = async () => {
    throw makeHttpError(503, 'Unavailable')
  }
  assert.deepEqual(await fetchNpmNightlyVersionChecked('pkg'), {
    reachable: false,
  })
})

test('fetchLatestGitHead reads full packument gitHead or reports unpublished/unreachable', async () => {
  resetMocks()
  mockState.httpJsonHandler = async () => ({})
  assert.deepEqual(await fetchLatestGitHead('pkg'), { reachable: true })

  mockState.httpJsonHandler = async () => ({
    'dist-tags': { latest: '1.0.0' },
    versions: { '1.0.0': { gitHead: 'abcdef1234' } },
  })
  assert.deepEqual(await fetchLatestGitHead('pkg'), {
    reachable: true,
    sha: 'abcdef1234',
    version: '1.0.0',
  })

  mockState.httpJsonHandler = async () => ({
    'dist-tags': { latest: '1.0.0' },
    versions: { '1.0.0': { gitHead: '' } },
  })
  assert.deepEqual(await fetchLatestGitHead('pkg'), {
    reachable: true,
    sha: undefined,
    version: '1.0.0',
  })

  mockState.httpJsonHandler = async () => {
    throw new Error('timeout')
  }
  assert.deepEqual(await fetchLatestGitHead('pkg'), { reachable: false })
})

test('classifyPreviousSameMajorNpmSource and fetchPreviousSameMajorNpmSource classify release ancestry', async () => {
  resetMocks()
  const sha = 'A'.repeat(40)
  const lowerSha = sha.toLowerCase()

  assert.deepEqual(
    classifyPreviousSameMajorNpmSource('2.0.0', { '1.0.0': {} }, undefined),
    { reachable: true, release: undefined },
  )
  assert.deepEqual(
    classifyPreviousSameMajorNpmSource(
      '1.2.0',
      { '1.1.0': {} },
      { detail: 'none', kind: 'unprovenanced' },
    ),
    { reachable: false },
  )
  assert.deepEqual(
    classifyPreviousSameMajorNpmSource(
      '1.2.0',
      { '1.1.0': {} },
      {
        kind: 'attested',
        source: { gitCommit: undefined, uri: undefined },
      },
    ),
    { reachable: false },
  )
  assert.deepEqual(
    classifyPreviousSameMajorNpmSource(
      '1.2.0',
      { '1.1.0': { gitHead: 'f'.repeat(40) } },
      {
        kind: 'attested',
        source: { gitCommit: sha, uri: undefined },
      },
    ),
    { reachable: false },
  )
  assert.deepEqual(
    classifyPreviousSameMajorNpmSource(
      '1.2.0',
      { '1.1.0': { gitHead: lowerSha } },
      {
        kind: 'attested',
        source: { gitCommit: sha, uri: undefined },
      },
    ),
    { reachable: true, release: { sha: lowerSha, version: '1.1.0' } },
  )
  assert.deepEqual(
    classifyPreviousSameMajorNpmSource(
      '1.2.0',
      { '1.1.0': {} },
      {
        kind: 'attested',
        source: { gitCommit: sha, uri: undefined },
      },
    ),
    { reachable: true, release: { sha: lowerSha, version: '1.1.0' } },
  )

  mockState.httpJsonHandler = async () => ({})
  assert.deepEqual(await fetchPreviousSameMajorNpmSource('pkg', '1.2.0'), {
    reachable: false,
  })

  mockState.httpJsonHandler = async () => ({ versions: { '1.0.0': {} } })
  assert.deepEqual(await fetchPreviousSameMajorNpmSource('pkg', '2.0.0'), {
    reachable: true,
    release: undefined,
  })
  assert.equal(mockState.attestationCalls.length, 0)

  mockState.httpJsonHandler = async () => ({
    versions: { '1.1.0': { gitHead: lowerSha } },
  })
  mockState.attestationHandler = async () => ({
    kind: 'attested',
    source: { gitCommit: sha, uri: 'git+https://github.com/org/repo' },
  })
  assert.deepEqual(
    await fetchPreviousSameMajorNpmSource('@scope/pkg', '1.2.0'),
    { reachable: true, release: { sha: lowerSha, version: '1.1.0' } },
  )
  assert.deepEqual(mockState.attestationCalls, [
    { name: '@scope/pkg', version: '1.1.0' },
  ])

  mockState.httpJsonHandler = async () => {
    throw makeHttpError(404, 'Not Found')
  }
  assert.deepEqual(await fetchPreviousSameMajorNpmSource('pkg', '1.2.0'), {
    reachable: true,
    release: undefined,
  })

  mockState.httpJsonHandler = async () => {
    throw makeHttpError(500, 'Server Error')
  }
  assert.deepEqual(await fetchPreviousSameMajorNpmSource('pkg', '1.2.0'), {
    reachable: false,
  })
})

test('fetchRegistryReleaseStateChecked and fetchRegistryReleaseState validate shapes and handle 404/errors', async () => {
  resetMocks()
  for (const malformed of [
    null,
    [],
    { time: 'bad' },
    { time: { created: 123 } },
    { 'dist-tags': [], time: { created: '2026-01-01T00:00:00Z' } },
    {
      'dist-tags': { latest: 42 },
      time: { created: '2026-01-01T00:00:00Z' },
    },
    {
      'dist-tags': { latest: '1.0.0' },
      time: { created: '2026-01-01T00:00:00Z' },
      versions: [],
    },
  ]) {
    mockState.httpJsonHandler = async () => malformed
    assert.deepEqual(await fetchRegistryReleaseStateChecked('pkg'), {
      reachable: false,
    })
    assert.equal(await fetchRegistryReleaseState('pkg'), undefined)
  }

  mockState.httpJsonHandler = async () => ({
    time: { created: '2026-01-01T00:00:00Z' },
  })
  assert.deepEqual(await fetchRegistryReleaseStateChecked('pkg'), {
    reachable: true,
    state: {
      latest: undefined,
      timeMap: { created: '2026-01-01T00:00:00Z' },
      versions: [],
    },
  })

  mockState.httpJsonHandler = async () => ({
    'dist-tags': { latest: '1.0.0' },
    time: { '1.0.0': '2026-01-01T00:00:00Z' },
    versions: { '1.0.0': {} },
  })
  assert.deepEqual(await fetchRegistryReleaseState('pkg'), {
    latest: '1.0.0',
    timeMap: { '1.0.0': '2026-01-01T00:00:00Z' },
    versions: ['1.0.0'],
  })

  mockState.httpJsonHandler = async () => {
    throw makeHttpError(404, 'Not Found')
  }
  assert.deepEqual(await fetchRegistryReleaseStateChecked('pkg'), {
    reachable: true,
    state: { latest: undefined, timeMap: {}, versions: [] },
  })

  mockState.httpJsonHandler = async () => {
    throw new Error('network down')
  }
  assert.deepEqual(await fetchRegistryReleaseStateChecked('pkg'), {
    reachable: false,
  })
})

test('isPublishedVersionChecked and isAlreadyPublished handle live, 404, malformed, and error responses', async () => {
  resetMocks()
  mockState.httpJsonHandler = async () => ({ versions: { '1.0.0': {} } })
  assert.equal(await isPublishedVersionChecked('pkg', '1.0.0'), true)
  assert.equal(await isPublishedVersionChecked('pkg', '2.0.0'), false)
  assert.equal(await isPublishedVersionChecked('pkg', 'toString'), false)
  assert.equal(await isAlreadyPublished('pkg', '1.0.0'), true)

  for (const malformed of [
    null,
    'text',
    [],
    {},
    { versions: null },
    { versions: 'bad' },
    { versions: [] },
  ]) {
    mockState.httpJsonHandler = async () => malformed
    await assert.rejects(
      () => isPublishedVersionChecked('pkg', '1.0.0'),
      TypeError,
    )
    assert.equal(await isAlreadyPublished('pkg', '1.0.0'), false)
  }

  mockState.httpJsonHandler = async () => {
    throw makeHttpError(404, 'Not Found')
  }
  assert.equal(await isPublishedVersionChecked('pkg', '1.0.0'), false)

  mockState.httpJsonHandler = async () => {
    throw makeHttpError(500, 'Server Error')
  }
  await assert.rejects(
    () => isPublishedVersionChecked('pkg', '1.0.0'),
    HttpResponseError,
  )
  assert.equal(await isAlreadyPublished('pkg', '1.0.0'), false)
})

test('fetchPublishedState returns latest and versions or falls back on empty/error', async () => {
  resetMocks()
  mockState.httpJsonHandler = async () => ({
    'dist-tags': { latest: '1.1.0' },
    versions: { '1.0.0': {}, '1.1.0': {} },
  })
  assert.deepEqual(await fetchPublishedState('pkg'), {
    latest: '1.1.0',
    versions: ['1.0.0', '1.1.0'],
  })

  mockState.httpJsonHandler = async () => ({})
  assert.deepEqual(await fetchPublishedState('pkg'), {
    latest: undefined,
    versions: [],
  })

  mockState.httpJsonHandler = async () => {
    throw new Error('offline')
  }
  assert.deepEqual(await fetchPublishedState('pkg'), {
    latest: undefined,
    versions: [],
  })
})

test('packumentAcceptHeader, projectVersionTrustInfo, and fetchVersionTrustInfo project metadata', async () => {
  resetMocks()
  assert.equal(
    packumentAcceptHeader('abbreviated'),
    'application/vnd.npm.install-v1+json',
  )
  assert.equal(packumentAcceptHeader('full'), 'application/json')

  const emptyInfo = projectVersionTrustInfo({})
  assert.deepEqual(emptyInfo, {})
  assert.equal('approver' in emptyInfo, false)

  const fullEntry = {
    _npmUser: {
      approver: 'alice',
      trustedPublisher: { id: 'github-actions', oidcConfigId: 'oidc-1' },
    },
    dist: {
      attestations: {
        provenance: { predicateType: 'https://slsa.dev/provenance/v1' },
        url: 'https://registry.npmjs.org/-/npm/v1/attestations/pkg@1.0.0',
      },
      integrity: 'sha512-abc',
      shasum: 'deadbeef',
      tarball: 'https://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz',
    },
  }
  assert.deepEqual(projectVersionTrustInfo(fullEntry), {
    approver: 'alice',
    attestations: fullEntry.dist.attestations,
    integrity: 'sha512-abc',
    shasum: 'deadbeef',
    tarball: 'https://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz',
    trustedPublisher: fullEntry._npmUser.trustedPublisher,
  })

  mockState.httpJsonHandler = async () => ({ versions: { '1.0.0': fullEntry } })
  const abbreviated = await fetchVersionTrustInfo('pkg')
  assert.equal(
    (mockState.httpCalls[0]?.options as { headers?: Record<string, string> })
      ?.headers?.['accept'],
    'application/vnd.npm.install-v1+json',
  )
  assert.equal(abbreviated['1.0.0']?.approver, 'alice')

  mockState.httpJsonHandler = async () => ({})
  assert.deepEqual(await fetchVersionTrustInfo('pkg', 'full'), {})

  mockState.httpJsonHandler = async () => {
    throw new Error('404')
  }
  assert.deepEqual(await fetchVersionTrustInfo('pkg'), {})
})

test('diagnoseStageConflict distinguishes published versions from potential stage conflicts', async () => {
  resetMocks()
  assert.deepEqual(
    await diagnoseStageConflict('pkg', '1.0.0', {
      fetchState: async () => ({ latest: '1.0.0', versions: ['1.0.0'] }),
    }),
    [],
  )

  const lines = await diagnoseStageConflict('pkg', '1.0.1', {
    fetchState: async () => ({ latest: '1.0.0', versions: ['1.0.0'] }),
  })
  assert.equal(lines.length, 8)
  assert.match(lines[0] ?? '', /pkg@1\.0\.1/u)

  mockState.httpJsonHandler = async () => ({ versions: { '1.0.0': {} } })
  const defaultFetchLines = await diagnoseStageConflict('pkg', '1.0.2')
  assert.equal(defaultFetchLines.length, 8)
  assert.match(defaultFetchLines[0] ?? '', /pkg@1\.0\.2/u)
})

test('diagnoseStagedAuthFailure reports missing or mismatched trusted publisher in GitHub Actions', async () => {
  resetMocks()
  await withEnv({ GITHUB_ACTIONS: undefined }, async () => {
    assert.deepEqual(await diagnoseStagedAuthFailure('pkg'), [])
  })

  mockState.httpJsonHandler = async () => ({ versions: { '1.0.0': {} } })
  await withEnv(
    {
      GITHUB_ACTIONS: 'true',
      GITHUB_REPOSITORY: undefined,
      GITHUB_WORKFLOW_REF: undefined,
    },
    async () => {
      const lines = await diagnoseStagedAuthFailure('@scope/pkg')
      const joined = lines.join('\n')
      assert.match(joined, /NOT registered for @scope\/pkg/u)
      assert.match(joined, /repository <owner>\/<repo>/u)
      assert.match(joined, /workflow \.github\/workflows\/publish-npm\.yml/u)
    },
  )

  mockState.httpJsonHandler = async () => ({
    versions: {
      '1.0.0': {
        _npmUser: { trustedPublisher: { id: 'gh-oidc' } },
      },
      '1.1.0': {
        _npmUser: { trustedPublisher: {} },
      },
    },
  })
  await withEnv(
    {
      GITHUB_ACTIONS: 'true',
      GITHUB_REPOSITORY: 'vowen/repo',
      GITHUB_WORKFLOW_REF:
        'vowen/repo/.github/workflows/custom-publish.yml@refs/heads/main',
    },
    async () => {
      const lines = await diagnoseStagedAuthFailure('@scope/pkg')
      const joined = lines.join('\n')
      assert.match(joined, /OIDC claims do not match @scope\/pkg/u)
      assert.match(joined, /1\.1\.0 published via trusted publisher/u)
      assert.match(joined, /<unknown>/u)
      assert.match(joined, /repository vowen\/repo/u)
      assert.match(joined, /workflow \.github\/workflows\/custom-publish\.yml/u)
    },
  )
})
