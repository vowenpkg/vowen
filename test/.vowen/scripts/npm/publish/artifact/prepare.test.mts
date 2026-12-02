import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import type { NpmArtifactSelectionExpectation } from '../../../../../../.vowen/scripts/npm/publish/artifact/select.mts'

const MOCK_KEY = Symbol.for('vowen.test.prepareArtifactMocks')

const mockState = {
  failSafeDelete: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:prepare-fs-safe') {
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
          const state = globalThis[Symbol.for('vowen.test.prepareArtifactMocks')]
          export async function safeDelete(target, options) {
            if (state.failSafeDelete) {
              throw new Error('Injected safeDelete failure')
            }
            return realSafeDelete(target, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/npm/publish/artifact/prepare.mts',
      ) &&
      specifier === '../../../fs/safe.mts'
    ) {
      return { shortCircuit: true, url: 'mock:prepare-fs-safe' }
    }
    return nextResolve(specifier, context)
  },
})

const { prepareNpmReleaseArtifact } =
  await import('../../../../../../.vowen/scripts/npm/publish/artifact/prepare.mts')

test.after(() => {
  hooks.deregister()
})

const EXPECTED: NpmArtifactSelectionExpectation = {
  appleTeamId: 'TEAM123456',
  packageName: 'vowen',
  packageVersion: '1.2.3',
  qualificationRunAttempt: 1,
  repository: 'vowen-org/vowen',
  runId: 42,
  sourceSha: 'a'.repeat(40),
  workflowPath: '.github/workflows/release.yml',
}

function sha256Hex(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function createSelectedResult(
  packageBytes: Buffer,
  overrides?: { packageName?: string; packageVersion?: string },
) {
  const packageSha256 = Buffer.isBuffer(packageBytes)
    ? sha256Hex(packageBytes)
    : 'a'.repeat(64)
  return {
    artifact: {
      packageBytes,
      receipt: {
        darwinSigning: [],
        packageSha256,
        runAttempt: 1,
        runId: EXPECTED.runId,
        sourceSha: EXPECTED.sourceSha,
        verifierSha256: 'b'.repeat(64),
      },
      verifierBytes: Buffer.from('verifier'),
    },
    selected: {
      ...EXPECTED,
      artifactId: 99,
      packageName: overrides?.packageName ?? EXPECTED.packageName,
      packageVersion: overrides?.packageVersion ?? EXPECTED.packageVersion,
      runAttempt: 1,
    },
  }
}

test('prepareNpmReleaseArtifact writes package.tgz, validates identity, and handles cleanup states', async t => {
  const packageBytes = Buffer.from('tarball-bytes')
  const prepared = await prepareNpmReleaseArtifact(EXPECTED, {
    selectArtifact: async () => createSelectedResult(packageBytes),
  })
  t.after(async () => {
    mockState.failSafeDelete = false
    await prepared.cleanup()
  })

  assert.equal(prepared.packageSha256, sha256Hex(packageBytes))
  assert.equal(prepared.selected.artifactId, 99)

  const tarballPath = await prepared.packTarball(
    EXPECTED.packageName,
    EXPECTED.packageVersion,
  )
  assert.ok(tarballPath)
  assert.equal(path.basename(tarballPath), 'package.tgz')
  assert.deepEqual(readFileSync(tarballPath), packageBytes)
  assert.equal(statSync(tarballPath).mode & 0o777, 0o600)

  await assert.rejects(
    () => prepared.packTarball('other', EXPECTED.packageVersion),
    /Prepared npm release artifact package identity differs\./,
  )
  await assert.rejects(
    () => prepared.packTarball(EXPECTED.packageName, '9.9.9'),
    /Prepared npm release artifact package identity differs\./,
  )

  const artifactDir = path.dirname(tarballPath)
  const firstCleanup = prepared.cleanup()
  const concurrentCleanup = prepared.cleanup()

  await assert.rejects(
    () => prepared.packTarball(EXPECTED.packageName, EXPECTED.packageVersion),
    /Prepared npm release artifact is closed\./,
  )

  await Promise.all([firstCleanup, concurrentCleanup])
  assert.equal(existsSync(artifactDir), false)

  // Subsequent cleanup after completion is a no-op.
  await prepared.cleanup()
})

test('prepareNpmReleaseArtifact rejects mismatched selected package identity', async () => {
  const bytes = Buffer.from('tarball')
  await assert.rejects(
    () =>
      prepareNpmReleaseArtifact(EXPECTED, {
        selectArtifact: async () =>
          createSelectedResult(bytes, { packageName: 'other' }),
      }),
    /Selected npm artifact package identity is invalid\./,
  )
  await assert.rejects(
    () =>
      prepareNpmReleaseArtifact(EXPECTED, {
        selectArtifact: async () =>
          createSelectedResult(bytes, { packageVersion: '2.0.0' }),
      }),
    /Selected npm artifact package identity is invalid\./,
  )
})

test('prepareNpmReleaseArtifact uses default selectNpmReleaseArtifact when options are omitted', async () => {
  await assert.rejects(
    () =>
      prepareNpmReleaseArtifact({
        ...EXPECTED,
        repository: 'invalid repo',
      }),
    /Invalid npm artifact receipt\./,
  )
})

test('prepareNpmReleaseArtifact handles cleanup retry and write/delete failures', async t => {
  t.after(() => {
    mockState.failSafeDelete = false
  })

  const prepared = await prepareNpmReleaseArtifact(EXPECTED, {
    selectArtifact: async () => createSelectedResult(Buffer.from('tarball')),
  })
  const tarballPath = await prepared.packTarball(
    EXPECTED.packageName,
    EXPECTED.packageVersion,
  )
  assert.ok(tarballPath)
  const artifactDir = path.dirname(tarballPath)

  mockState.failSafeDelete = true
  await assert.rejects(
    () => prepared.cleanup(),
    /Cannot remove temporary npm release package files\./,
  )
  assert.equal(existsSync(artifactDir), true)

  mockState.failSafeDelete = false
  await prepared.cleanup()
  assert.equal(existsSync(artifactDir), false)

  // Write failure cleans up the created directory and throws generic preparation error.
  await assert.rejects(
    () =>
      prepareNpmReleaseArtifact(EXPECTED, {
        selectArtifact: async () =>
          createSelectedResult(null as unknown as Buffer),
      }),
    /Cannot prepare the selected npm release artifact\./,
  )

  // Write failure followed by safeDelete failure throws cleanup error.
  mockState.failSafeDelete = true
  await assert.rejects(
    () =>
      prepareNpmReleaseArtifact(EXPECTED, {
        selectArtifact: async () =>
          createSelectedResult(null as unknown as Buffer),
      }),
    /Cannot remove temporary npm release package files\./,
  )
})
