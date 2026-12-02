import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { gzipSync } from 'node:zlib'

import { createZipArchive } from '../../../../../../.vowen/scripts/artifact/zip.mts'
import type { NpmArtifactTransport } from '../../../../../../.vowen/scripts/npm/publish/artifact/read.mts'
import type { NpmReleaseArtifactExpectation } from '../../../../../../.vowen/scripts/npm/publish/artifact/verify.mts'
import { PACK_APP_TRIPLETS as NATIVE_TARGETS } from '../../../../../../.vowen/scripts/util/pack-app-triplets.mts'

const MOCK_KEY = Symbol.for('vowen.test.verifyArtifactMocks')

const mockState = {
  failSafeDelete: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:verify-fs-safe') {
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
          const state = globalThis[Symbol.for('vowen.test.verifyArtifactMocks')]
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
        '/.vowen/scripts/npm/publish/artifact/verify.mts',
      ) &&
      specifier === '../../../fs/safe.mts'
    ) {
      return { shortCircuit: true, url: 'mock:verify-fs-safe' }
    }
    return nextResolve(specifier, context)
  },
})

const { readNpmReleaseArtifact } =
  await import('../../../../../../.vowen/scripts/npm/publish/artifact/verify.mts')

test.after(() => {
  hooks.deregister()
})

const VALID_SHA = 'a'.repeat(40)

const EXPECTED: NpmReleaseArtifactExpectation = {
  appleTeamId: 'TEAM123456',
  artifactId: 99,
  packageName: 'vowen',
  packageVersion: '1.2.3',
  qualificationRunAttempt: 1,
  repository: 'vowen-org/vowen',
  runAttempt: 1,
  runId: 42,
  sourceSha: VALID_SHA,
  workflowPath: '.github/workflows/release.yml',
}

function sha256Hex(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function createUstarArchive(
  entries: ReadonlyArray<{ name: string; content: Buffer }>,
): Buffer {
  const blocks: Buffer[] = []
  for (const entry of entries) {
    const header = Buffer.alloc(512, 0)
    header.write(entry.name, 0, 100, 'utf8')
    header.write('0000644\0', 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(
      `${entry.content.length.toString(8).padStart(11, '0')}\0`,
      124,
      12,
      'ascii',
    )
    header.write('00000000000\0', 136, 12, 'ascii')
    header.fill(0x20, 148, 156)
    header.write('0', 156, 1, 'ascii')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    let checksum = 0
    for (let i = 0; i < 512; i += 1) {
      checksum += header[i]!
    }
    header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
    blocks.push(header, entry.content)
    const remainder = entry.content.length % 512
    if (remainder !== 0) {
      blocks.push(Buffer.alloc(512 - remainder, 0))
    }
  }
  blocks.push(Buffer.alloc(1024, 0))
  return Buffer.concat(blocks)
}

function createValidArtifactArchive() {
  const tarEntries: Array<{ name: string; content: Buffer }> = []
  const binaries: Record<string, string> = {}
  const darwinBinaries: Record<'darwin-arm64' | 'darwin-x64', Buffer> = {
    'darwin-arm64': Buffer.alloc(0),
    'darwin-x64': Buffer.alloc(0),
  }

  tarEntries.push({
    name: 'package/package.json',
    content: Buffer.from(
      JSON.stringify({
        name: EXPECTED.packageName,
        version: EXPECTED.packageVersion,
      }),
    ),
  })

  for (const target of NATIVE_TARGETS) {
    const executable = target.startsWith('win32-') ? '.exe' : ''
    const content = Buffer.from(`binary-${target}`)
    tarEntries.push({
      name: `package/dist/sea/socket-${target}${executable}`,
      content,
    })
    binaries[target] = sha256Hex(content)
    if (target === 'darwin-arm64' || target === 'darwin-x64') {
      darwinBinaries[target] = content
    }
  }

  tarEntries.push({
    name: 'package/dist/sea/manifest.generated.json',
    content: Buffer.from(
      JSON.stringify({
        binaries,
        mode: 'production',
        packageName: EXPECTED.packageName,
        packageVersion: EXPECTED.packageVersion,
      }),
    ),
  })

  const packageBytes = gzipSync(createUstarArchive(tarEntries))
  const verifierBytes = Buffer.from('export const verified = true\n')
  const receipt = {
    appleTeamId: EXPECTED.appleTeamId,
    darwinSigning: [
      {
        hardenedRuntime: true,
        notarizationStatus: 'Accepted',
        sha256: sha256Hex(darwinBinaries['darwin-arm64']),
        submissionId: '11111111-1111-4111-8111-111111111111',
        target: 'darwin-arm64',
        teamId: EXPECTED.appleTeamId,
        verified: true,
      },
      {
        hardenedRuntime: true,
        notarizationStatus: 'Accepted',
        sha256: sha256Hex(darwinBinaries['darwin-x64']),
        submissionId: '22222222-2222-4222-8222-222222222222',
        target: 'darwin-x64',
        teamId: EXPECTED.appleTeamId,
        verified: true,
      },
    ],
    packageName: EXPECTED.packageName,
    packageSha256: sha256Hex(packageBytes),
    packageVersion: EXPECTED.packageVersion,
    repository: EXPECTED.repository,
    runAttempt: EXPECTED.runAttempt,
    runId: EXPECTED.runId,
    schemaVersion: 1,
    sourceSha: VALID_SHA,
    verifierSha256: sha256Hex(verifierBytes),
    workflowPath: EXPECTED.workflowPath,
  }

  const archive = createZipArchive([
    { name: 'package.tgz', data: packageBytes },
    { name: 'verifier.generated.mjs', data: verifierBytes },
    { name: 'receipt.json', data: Buffer.from(JSON.stringify(receipt)) },
  ])

  return { archive, darwinBinaries, packageBytes, receipt, verifierBytes }
}

test('readNpmReleaseArtifact verifies artifact using default readEnvelope and inspectPackage', async () => {
  const { archive, packageBytes, verifierBytes } = createValidArtifactArchive()
  const digest = `sha256:${sha256Hex(archive)}`
  const prefix = `repos/${EXPECTED.repository}/actions`

  const transport: NpmArtifactTransport = {
    async download(endpoint, destination) {
      assert.equal(endpoint, `${prefix}/artifacts/${EXPECTED.artifactId}/zip`)
      writeFileSync(destination, archive)
    },
    async json(endpoint) {
      if (
        endpoint ===
        `${prefix}/runs/${EXPECTED.runId}/attempts/${EXPECTED.qualificationRunAttempt}`
      ) {
        return {
          id: EXPECTED.runId,
          run_attempt: EXPECTED.qualificationRunAttempt,
          head_sha: VALID_SHA,
          event: 'workflow_dispatch',
          status: 'completed',
          conclusion: 'success',
          path: EXPECTED.workflowPath,
          repository: { full_name: EXPECTED.repository },
          head_repository: { full_name: EXPECTED.repository },
        }
      }
      if (endpoint === `${prefix}/artifacts/${EXPECTED.artifactId}`) {
        return {
          id: EXPECTED.artifactId,
          name: `npm-release-${VALID_SHA}-${EXPECTED.runId}-${EXPECTED.runAttempt}`,
          expired: false,
          size_in_bytes: archive.length,
          digest,
          workflow_run: {
            id: EXPECTED.runId,
            head_sha: VALID_SHA,
          },
        }
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`)
    },
  }

  const verified = await readNpmReleaseArtifact(
    { ...EXPECTED, sourceSha: VALID_SHA.toUpperCase() },
    { transport },
  )
  assert.deepEqual(verified.packageBytes, packageBytes)
  assert.deepEqual(verified.verifierBytes, verifierBytes)
  assert.equal(verified.receipt.runId, EXPECTED.runId)
  assert.equal(verified.receipt.sourceSha, VALID_SHA)
})

test('readNpmReleaseArtifact passes packageAdapters and custom hooks and handles verification/cleanup errors', async t => {
  t.after(() => {
    mockState.failSafeDelete = false
  })

  const { darwinBinaries, packageBytes, receipt, verifierBytes } =
    createValidArtifactArchive()

  let seenTarballPath: string | undefined
  let seenAdapters: unknown
  const customAdapters = { inspect: () => undefined }
  const verified = await readNpmReleaseArtifact(EXPECTED, {
    packageAdapters: customAdapters,
    readEnvelope: async () => ({
      packageBytes,
      verifierBytes,
      receipt,
    }),
    inspectPackage: (tarballPath, _expected, adapters) => {
      seenTarballPath = tarballPath
      seenAdapters = adapters
      return { darwinBinaries }
    },
  })

  assert.ok(seenTarballPath?.endsWith(`${path.sep}package.tgz`))
  assert.equal(seenAdapters, customAdapters)
  assert.deepEqual(verified.packageBytes, packageBytes)

  // Invalid expectation (fails before mkdtemp, directory stays undefined).
  await assert.rejects(
    () =>
      readNpmReleaseArtifact({
        ...EXPECTED,
        repository: 'bad repo',
      }),
    /Cannot verify the selected npm release artifact\./,
  )

  // Verification failure after mkdtemp triggers cleanup.
  await assert.rejects(
    () =>
      readNpmReleaseArtifact(EXPECTED, {
        readEnvelope: async () => ({
          packageBytes,
          verifierBytes,
          receipt,
        }),
        inspectPackage: () => {
          throw new Error('bad package')
        },
      }),
    /Cannot verify the selected npm release artifact\./,
  )

  // Cleanup failure overrides result/verification failure.
  mockState.failSafeDelete = true
  await assert.rejects(
    () =>
      readNpmReleaseArtifact(EXPECTED, {
        readEnvelope: async () => ({
          packageBytes,
          verifierBytes,
          receipt,
        }),
        inspectPackage: () => ({ darwinBinaries }),
      }),
    /Cannot remove temporary npm release package files\./,
  )
})
