import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { NPM_REGISTRY_URL } from '../../../../../.vowen/scripts/constants/npm-registry.mts'
import { HttpResponseError } from '../../../../../.vowen/scripts/http-request.mts'

interface ProvenanceMockState {
  httpJsonCalls: Array<{ url: string; options: Record<string, unknown> }>
  httpJsonHandler: (
    url: string,
    options: Record<string, unknown>,
  ) => Promise<unknown>
}

const MOCK_KEY = Symbol.for('vowen.test.npmProvenanceMocks')
const mockState: ProvenanceMockState = {
  httpJsonCalls: [],
  httpJsonHandler: async () => ({ attestations: [] }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:provenance-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { HttpResponseError } from ${JSON.stringify(new URL('../../../../../.vowen/scripts/http-request.mts', import.meta.url).href)}
          const state = globalThis[Symbol.for('vowen.test.npmProvenanceMocks')]
          export async function httpJson(url, options = {}) {
            state.httpJsonCalls.push({ url, options })
            return state.httpJsonHandler(url, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/npm/provenance.mts',
      ) &&
      specifier === '../../http-request.mts'
    ) {
      return { shortCircuit: true, url: 'mock:provenance-http-request' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  classifyAttestationBody,
  decodeDsseStatement,
  fetchAttestedGitSource,
  npmAttestationUrl,
  readStatementGitSource,
  selectSlsaAttestation,
} = await import('../../../../../.vowen/scripts/registry/npm/provenance.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.httpJsonCalls.length = 0
  mockState.httpJsonHandler = async () => ({ attestations: [] })
}

function encodeStatement(statement: unknown): {
  dsseEnvelope: { payload: string }
} {
  return {
    dsseEnvelope: {
      payload: Buffer.from(JSON.stringify(statement), 'utf8').toString(
        'base64',
      ),
    },
  }
}

const COMMIT_SHA = '0123456789abcdef0123456789abcdef01234567'
const SHA512 = 'a'.repeat(128)

function validReservationStatement(overrides: Record<string, unknown> = {}) {
  return {
    _type: 'https://in-toto.io/Statement/v1',
    predicateType: 'https://slsa.dev/provenance/v1',
    subject: [
      {
        name: 'pkg:npm/example@1.0.0',
        digest: { sha512: SHA512 },
      },
    ],
    predicate: {
      buildDefinition: {
        buildType:
          'https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1',
        externalParameters: {
          workflow: {
            repository: 'https://github.com/vowen/repo',
            ref: 'refs/heads/main',
            path: '.github/workflows/publish-npm.yml',
          },
        },
        internalParameters: {
          github: { event_name: 'workflow_dispatch' },
        },
        resolvedDependencies: [
          {
            uri: 'git+https://github.com/vowen/repo@refs/heads/main',
            digest: { gitCommit: COMMIT_SHA },
          },
        ],
      },
      runDetails: {
        builder: { id: 'https://github.com/actions/runner/github-hosted' },
        metadata: {
          invocationId:
            'https://github.com/vowen/repo/actions/runs/42/attempts/1',
        },
      },
    },
    ...overrides,
  }
}

test('npmAttestationUrl encodes scoped and unscoped package names', () => {
  assert.equal(
    npmAttestationUrl('vowen', '1.2.3'),
    `${NPM_REGISTRY_URL}/-/npm/v1/attestations/vowen@1.2.3`,
  )
  assert.equal(
    npmAttestationUrl('@vowen/core', '1.2.3'),
    `${NPM_REGISTRY_URL}/-/npm/v1/attestations/@vowen%2Fcore@1.2.3`,
  )
})

test('selectSlsaAttestation skips publish attestations and non-string predicates', () => {
  assert.equal(selectSlsaAttestation([]), undefined)
  assert.equal(
    selectSlsaAttestation([
      undefined,
      { predicateType: 123 },
      {
        predicateType:
          'https://github.com/npm/attestation/tree/main/specs/publish/v0.1',
      },
    ]),
    undefined,
  )
  const slsaEntry = {
    predicateType: 'https://slsa.dev/provenance/v1',
    bundle: { dsseEnvelope: {} },
  }
  assert.equal(
    selectSlsaAttestation([
      {
        predicateType:
          'https://github.com/npm/attestation/tree/main/specs/publish/v0.1',
      },
      slsaEntry,
    ]),
    slsaEntry,
  )
})

test('decodeDsseStatement decodes valid base64 JSON and rejects invalid bundles', () => {
  assert.equal(decodeDsseStatement(undefined), undefined)
  assert.equal(decodeDsseStatement({}), undefined)
  assert.equal(
    decodeDsseStatement({ dsseEnvelope: { payload: '' } }),
    undefined,
  )
  assert.equal(
    decodeDsseStatement({ dsseEnvelope: { payload: 42 } }),
    undefined,
  )
  assert.equal(
    decodeDsseStatement({
      dsseEnvelope: {
        payload: Buffer.from('{invalid', 'utf8').toString('base64'),
      },
    }),
    undefined,
  )
  assert.deepEqual(decodeDsseStatement(encodeStatement({ ok: true })), {
    ok: true,
  })
})

test('readStatementGitSource extracts gitCommit and uri safely', () => {
  assert.equal(readStatementGitSource(undefined), undefined)
  assert.equal(
    readStatementGitSource({ predicate: { buildDefinition: {} } }),
    undefined,
  )
  assert.equal(
    readStatementGitSource({
      predicate: { buildDefinition: { resolvedDependencies: [] } },
    }),
    undefined,
  )
  assert.deepEqual(
    readStatementGitSource({
      predicate: {
        buildDefinition: {
          resolvedDependencies: [undefined],
        },
      },
    }),
    { gitCommit: undefined, uri: undefined },
  )
  assert.deepEqual(
    readStatementGitSource({
      predicate: {
        buildDefinition: {
          resolvedDependencies: [{ digest: { gitCommit: 123 }, uri: 456 }],
        },
      },
    }),
    { gitCommit: undefined, uri: undefined },
  )
  assert.deepEqual(
    readStatementGitSource({
      predicate: {
        buildDefinition: {
          resolvedDependencies: [
            {
              digest: { gitCommit: COMMIT_SHA },
              uri: 'git+https://github.com/vowen/repo@refs/heads/main',
            },
          ],
        },
      },
    }),
    {
      gitCommit: COMMIT_SHA,
      uri: 'git+https://github.com/vowen/repo@refs/heads/main',
    },
  )
})

test('classifyAttestationBody handles empty, non-SLSA, unreadable, and attested payloads', () => {
  assert.deepEqual(classifyAttestationBody(undefined), {
    detail: 'the attestation endpoint returned no attestations',
    kind: 'unprovenanced',
  })
  assert.deepEqual(classifyAttestationBody({ attestations: [] }), {
    detail: 'the attestation endpoint returned no attestations',
    kind: 'unprovenanced',
  })
  assert.deepEqual(
    classifyAttestationBody({
      attestations: [{ predicateType: 'publish/v0.1' }, {}],
    }),
    {
      detail:
        'no SLSA predicateType among the attestations (saw: publish/v0.1, undefined)',
      kind: 'unprovenanced',
    },
  )
  assert.deepEqual(
    classifyAttestationBody({
      attestations: [
        { predicateType: 'https://slsa.dev/provenance/v1', bundle: {} },
      ],
    }),
    {
      detail: 'the SLSA attestation bundle carried no decodable DSSE payload',
      kind: 'unreadable',
    },
  )
  assert.deepEqual(
    classifyAttestationBody({
      attestations: [
        {
          predicateType: 'https://slsa.dev/provenance/v1',
          bundle: encodeStatement({ predicate: {} }),
        },
      ],
    }),
    {
      detail:
        'the SLSA statement named no predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit',
      kind: 'unreadable',
    },
  )

  const minimalStatement = {
    predicate: {
      buildDefinition: {
        resolvedDependencies: [
          {
            digest: { gitCommit: COMMIT_SHA },
            uri: 'git+https://github.com/vowen/repo@refs/heads/main',
          },
        ],
      },
    },
  }
  const minimalBundle = encodeStatement(minimalStatement)
  assert.deepEqual(
    classifyAttestationBody({
      attestations: [
        {
          predicateType: 'https://slsa.dev/provenance/v1',
          bundle: minimalBundle,
        },
      ],
    }),
    {
      bundle: minimalBundle,
      kind: 'attested',
      source: {
        gitCommit: COMMIT_SHA,
        uri: 'git+https://github.com/vowen/repo@refs/heads/main',
      },
    },
  )

  const reservationBundle = encodeStatement(validReservationStatement())
  const singleSlsa = classifyAttestationBody({
    attestations: [
      { predicateType: 'https://github.com/npm/attestation/publish/v0.1' },
      {
        predicateType: 'https://slsa.dev/provenance/v1',
        bundle: reservationBundle,
      },
    ],
  })
  assert.equal(singleSlsa.kind, 'attested')
  if (singleSlsa.kind === 'attested') {
    assert.deepEqual(singleSlsa.source.reservation, {
      gitCommit: COMMIT_SHA,
      invocation: 'https://github.com/vowen/repo/actions/runs/42/attempts/1',
      ref: 'refs/heads/main',
      repository: 'vowen/repo',
      sha512: SHA512,
      subject: 'pkg:npm/example@1.0.0',
    })
  }

  const multipleSlsa = classifyAttestationBody({
    attestations: [
      {
        predicateType: 'https://slsa.dev/provenance/v1',
        bundle: reservationBundle,
      },
      {
        predicateType: 'https://slsa.dev/provenance/v0.2',
        bundle: reservationBundle,
      },
    ],
  })
  assert.equal(multipleSlsa.kind, 'attested')
  if (multipleSlsa.kind === 'attested') {
    assert.equal(multipleSlsa.source.reservation, undefined)
  }
})

test('fetchAttestedGitSource classifies 200, 404, 5xx, and network errors', async () => {
  resetMocks()
  const bundle = encodeStatement({
    predicate: {
      buildDefinition: {
        resolvedDependencies: [
          {
            digest: { gitCommit: COMMIT_SHA },
            uri: 'git+https://github.com/vowen/repo@refs/heads/main',
          },
        ],
      },
    },
  })
  mockState.httpJsonHandler = async () => ({
    attestations: [{ predicateType: 'https://slsa.dev/provenance/v1', bundle }],
  })
  const okResult = await fetchAttestedGitSource('@vowen/core', '1.0.0')
  assert.equal(okResult.kind, 'attested')
  assert.equal(
    mockState.httpJsonCalls[0]?.url,
    `${NPM_REGISTRY_URL}/-/npm/v1/attestations/@vowen%2Fcore@1.0.0`,
  )
  assert.deepEqual(mockState.httpJsonCalls[0]?.options, {
    headers: { accept: 'application/json' },
    timeout: 15_000,
  })

  mockState.httpJsonHandler = async () => {
    throw new HttpResponseError({
      body: Buffer.alloc(0),
      headers: {},
      ok: false,
      status: 404,
      statusText: 'Not Found',
      url: 'https://registry.npmjs.org/-/npm/v1/attestations/pkg@1.0.0',
      json: () => ({}),
      text: () => '',
    })
  }
  assert.deepEqual(await fetchAttestedGitSource('pkg', '1.0.0'), {
    detail: 'the registry has no attestations for this version (404)',
    kind: 'unprovenanced',
  })

  mockState.httpJsonHandler = async () => {
    throw new HttpResponseError({
      body: Buffer.alloc(0),
      headers: {},
      ok: false,
      status: 503,
      statusText: 'Service Unavailable',
      url: 'https://registry.npmjs.org/-/npm/v1/attestations/pkg@1.0.0',
      json: () => ({}),
      text: () => '',
    })
  }
  assert.deepEqual(await fetchAttestedGitSource('pkg', '1.0.0'), {
    detail: 'the attestation endpoint could not be read (HTTP 503)',
    kind: 'unreadable',
  })

  mockState.httpJsonHandler = async () => {
    throw new Error('ECONNRESET')
  }
  assert.deepEqual(await fetchAttestedGitSource('pkg', '1.0.0'), {
    detail: 'the attestation endpoint could not be read (network error)',
    kind: 'unreadable',
  })
})
