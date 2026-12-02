import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { createZipArchive } from '../../../../../../.vowen/scripts/artifact/zip.mts'
import type { NpmSelectedArtifact } from '../../../../../../.vowen/scripts/npm/publish/artifact/read.mts'

const MOCK_KEY = Symbol.for('vowen.test.readArtifactMocks')

interface ReadMockState {
  failSafeDelete: boolean
  statSizeOverride: number | undefined
  requestGithub: (endpoint: string) => Promise<Buffer>
  downloadGithub: (
    endpoint: string,
    destination: string,
    maxBytes: number,
    options?: { timeoutMs?: number },
  ) => Promise<void>
}

function unconfiguredMock(name: string): never {
  throw new Error(`Unexpected call to unconfigured mock: ${name}`)
}

const mockState: ReadMockState = {
  downloadGithub: async () => unconfiguredMock('downloadGithub'),
  failSafeDelete: false,
  requestGithub: async () => unconfiguredMock('requestGithub'),
  statSizeOverride: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:read-fs-safe') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { safeDelete as realSafeDelete } from ${JSON.stringify(
            new URL(
              '../../../../../../.vowen/scripts/fs/safe.mts',
              import.meta.url,
            ).href,
          )}
          const state = globalThis[Symbol.for('vowen.test.readArtifactMocks')]
          export async function safeDelete(target, options) {
            if (state.failSafeDelete) {
              throw new Error('Injected safeDelete failure')
            }
            return realSafeDelete(target, options)
          }
        `,
      }
    }
    if (url === 'mock:read-fs-promises') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { mkdtemp, readFile, stat as realStat } from 'node:fs/promises'
          const state = globalThis[Symbol.for('vowen.test.readArtifactMocks')]
          export { mkdtemp, readFile }
          export async function stat(target) {
            const result = await realStat(target)
            if (state.statSizeOverride !== undefined) {
              return { ...result, size: state.statSizeOverride }
            }
            return result
          }
        `,
      }
    }
    if (url === 'mock:read-github-dispatch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.readArtifactMocks')]
          export async function requestGithubDispatchApi(endpoint) {
            return state.requestGithub(endpoint)
          }
          export async function downloadGithubDispatchApi(
            endpoint,
            destination,
            maxBytes,
            options,
          ) {
            return state.downloadGithub(endpoint, destination, maxBytes, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/npm/publish/artifact/read.mts',
      )
    ) {
      if (specifier === '../../../fs/safe.mts') {
        return { shortCircuit: true, url: 'mock:read-fs-safe' }
      }
      if (specifier === 'node:fs/promises') {
        return { shortCircuit: true, url: 'mock:read-fs-promises' }
      }
      if (specifier === '../../../registry/github-dispatch.mts') {
        return { shortCircuit: true, url: 'mock:read-github-dispatch' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  NPM_RELEASE_ARCHIVE_MAX_BYTES,
  npmReleaseArtifactName,
  parseNpmArtifactEnvelope,
  readNpmArtifactEnvelope,
} =
  await import('../../../../../../.vowen/scripts/npm/publish/artifact/read.mts')

test.after(() => {
  hooks.deregister()
})

const SOURCE_SHA = 'A1B2C3D4E5F6A1B2C3D4E5F6A1B2C3D4E5F6A1B2'
const EXPECTED: NpmSelectedArtifact = {
  artifactId: 777,
  qualificationRunAttempt: 3,
  repository: 'vowen-org/vowen',
  runAttempt: 2,
  runId: 501,
  sourceSha: SOURCE_SHA,
  workflowPath: '.github/workflows/release-npm.yml',
}

function sha256Digest(bytes: Buffer): string {
  return `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`
}

function makeRunResponse(overrides: Record<string, unknown> = {}) {
  return {
    conclusion: 'success',
    event: 'workflow_dispatch',
    head_repository: { full_name: EXPECTED.repository },
    head_sha: SOURCE_SHA,
    id: EXPECTED.runId,
    path: EXPECTED.workflowPath,
    repository: { full_name: EXPECTED.repository },
    run_attempt: EXPECTED.qualificationRunAttempt,
    status: 'completed',
    ...overrides,
  }
}

function makeArtifactMetadata(
  archive: Buffer,
  overrides: Record<string, unknown> = {},
) {
  return {
    digest: sha256Digest(archive),
    expired: false,
    id: EXPECTED.artifactId,
    name: npmReleaseArtifactName(EXPECTED),
    size_in_bytes: archive.length,
    workflow_run: {
      head_sha: SOURCE_SHA.toLowerCase(),
      id: EXPECTED.runId,
    },
    ...overrides,
  }
}

function makeArchive(options?: {
  packageBytes?: Buffer
  verifierBytes?: Buffer
  receiptBytes?: Buffer
}): Buffer {
  return createZipArchive([
    {
      data: options?.packageBytes ?? Buffer.from('package-tgz'),
      name: 'package.tgz',
    },
    {
      data: options?.verifierBytes ?? Buffer.from('verifier-mjs'),
      name: 'verifier.generated.mjs',
    },
    {
      data: options?.receiptBytes ?? Buffer.from(JSON.stringify({ ok: true })),
      name: 'receipt.json',
    },
  ])
}

test('npmReleaseArtifactName lowercases sourceSha and formats artifact name', () => {
  assert.equal(
    npmReleaseArtifactName(EXPECTED),
    `npm-release-${SOURCE_SHA.toLowerCase()}-501-2`,
  )
})

test('parseNpmArtifactEnvelope validates zip entries, sizes, UTF-8, and JSON', () => {
  const valid = makeArchive()
  const parsed = parseNpmArtifactEnvelope(valid)
  assert.deepEqual(parsed.packageBytes, Buffer.from('package-tgz'))
  assert.deepEqual(parsed.verifierBytes, Buffer.from('verifier-mjs'))
  assert.deepEqual(parsed.receipt, { ok: true })

  for (const invalidArchive of [
    Buffer.from('not-a-zip'),
    createZipArchive([{ data: Buffer.from('only-one'), name: 'package.tgz' }]),
    createZipArchive([
      { data: Buffer.from('a'), name: 'package.tgz' },
      { data: Buffer.from('b'), name: 'package.tgz' },
      { data: Buffer.from('{}'), name: 'receipt.json' },
    ]),
    makeArchive({ packageBytes: Buffer.alloc(0) }),
    makeArchive({ verifierBytes: Buffer.alloc(0) }),
    makeArchive({ receiptBytes: Buffer.alloc(0) }),
    makeArchive({ verifierBytes: Buffer.alloc(16 * 1024 * 1024 + 1) }),
    makeArchive({ receiptBytes: Buffer.alloc(16 * 1024 + 1) }),
    makeArchive({ receiptBytes: Buffer.from([0xff, 0xfe]) }),
    makeArchive({ receiptBytes: Buffer.from('{invalid-json') }),
  ]) {
    assert.throws(
      () => parseNpmArtifactEnvelope(invalidArchive),
      /Invalid npm release artifact envelope\./,
    )
  }
})

test('readNpmArtifactEnvelope verifies artifact using default transport and cleans up temp dir', async t => {
  t.after(() => {
    mockState.failSafeDelete = false
    mockState.statSizeOverride = undefined
  })

  const archive = makeArchive()
  const seenEndpoints: string[] = []
  mockState.requestGithub = async endpoint => {
    seenEndpoints.push(endpoint)
    if (
      endpoint ===
      `repos/${EXPECTED.repository}/actions/runs/${EXPECTED.runId}/attempts/${EXPECTED.qualificationRunAttempt}`
    ) {
      return Buffer.from(JSON.stringify(makeRunResponse()))
    }
    if (
      endpoint ===
      `repos/${EXPECTED.repository}/actions/artifacts/${EXPECTED.artifactId}`
    ) {
      return Buffer.from(JSON.stringify(makeArtifactMetadata(archive)))
    }
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }
  mockState.downloadGithub = async (endpoint, destination, maxBytes, opts) => {
    assert.equal(
      endpoint,
      `repos/${EXPECTED.repository}/actions/artifacts/${EXPECTED.artifactId}/zip`,
    )
    assert.equal(maxBytes, NPM_RELEASE_ARCHIVE_MAX_BYTES)
    assert.equal(opts?.timeoutMs, 120_000)
    await writeFile(destination, archive)
  }

  const envelope = await readNpmArtifactEnvelope(EXPECTED)
  assert.deepEqual(envelope.receipt, { ok: true })
  assert.equal(seenEndpoints.length, 2)
})

test('readNpmArtifactEnvelope rejects invalid selection, metadata, size, digest, and cleanup failures', async t => {
  t.after(() => {
    mockState.failSafeDelete = false
    mockState.statSizeOverride = undefined
  })

  // Invalid selected artifact inputs fail before creating any temp directory.
  for (const badSelected of [
    { ...EXPECTED, artifactId: 0 },
    { ...EXPECTED, artifactId: 1.5 },
    { ...EXPECTED, runId: undefined as unknown as number },
    { ...EXPECTED, runAttempt: 0 },
    { ...EXPECTED, qualificationRunAttempt: 1 },
  ]) {
    await assert.rejects(
      () =>
        readNpmArtifactEnvelope(badSelected, {
          download: async () => undefined,
          json: async () => ({}),
        }),
      /Cannot verify the selected npm release artifact\./,
    )
  }

  const archive = makeArchive()

  // Invalid artifact metadata shapes.
  for (const badMetadata of [
    null,
    [],
    { ...makeArtifactMetadata(archive), workflow_run: null },
    makeArtifactMetadata(archive, { id: 999 }),
    makeArtifactMetadata(archive, { name: 'wrong-name' }),
    makeArtifactMetadata(archive, { expired: true }),
    makeArtifactMetadata(archive, {
      workflow_run: { head_sha: SOURCE_SHA.toLowerCase(), id: 999 },
    }),
    makeArtifactMetadata(archive, {
      workflow_run: { head_sha: '0'.repeat(40), id: EXPECTED.runId },
    }),
    makeArtifactMetadata(archive, { size_in_bytes: 0 }),
    makeArtifactMetadata(archive, { size_in_bytes: '10' }),
    makeArtifactMetadata(archive, {
      size_in_bytes: NPM_RELEASE_ARCHIVE_MAX_BYTES + 1,
    }),
    makeArtifactMetadata(archive, { digest: 'sha256:bad' }),
  ]) {
    await assert.rejects(
      () =>
        readNpmArtifactEnvelope(EXPECTED, {
          download: async () => undefined,
          json: async endpoint =>
            endpoint.includes('/artifacts/') ? badMetadata : makeRunResponse(),
        }),
      /Cannot verify the selected npm release artifact\./,
    )
  }

  // Oversized downloaded archive on disk.
  mockState.statSizeOverride = NPM_RELEASE_ARCHIVE_MAX_BYTES + 1
  await assert.rejects(
    () =>
      readNpmArtifactEnvelope(EXPECTED, {
        download: async (_endpoint, destination) => {
          await writeFile(destination, archive)
        },
        json: async endpoint =>
          endpoint.includes('/artifacts/')
            ? makeArtifactMetadata(archive)
            : makeRunResponse(),
      }),
    /Cannot verify the selected npm release artifact\./,
  )
  mockState.statSizeOverride = undefined

  // Digest mismatch between metadata and downloaded zip.
  await assert.rejects(
    () =>
      readNpmArtifactEnvelope(EXPECTED, {
        download: async (_endpoint, destination) => {
          await writeFile(destination, Buffer.from('tampered'))
        },
        json: async endpoint =>
          endpoint.includes('/artifacts/')
            ? makeArtifactMetadata(archive)
            : makeRunResponse(),
      }),
    /Cannot verify the selected npm release artifact\./,
  )

  // Cleanup failure after successful or failed verification surfaces cleanup error.
  mockState.failSafeDelete = true
  await assert.rejects(
    () =>
      readNpmArtifactEnvelope(EXPECTED, {
        download: async (_endpoint, destination) => {
          await writeFile(destination, archive)
        },
        json: async endpoint =>
          endpoint.includes('/artifacts/')
            ? makeArtifactMetadata(archive)
            : makeRunResponse(),
      }),
    /Cannot remove temporary npm release artifact files\./,
  )
})
