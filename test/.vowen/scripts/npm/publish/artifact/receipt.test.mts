import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'

import {
  validateNpmArtifactReceipt,
  validateNpmArtifactReceiptExpectation,
} from '../../../../../../.vowen/scripts/npm/publish/artifact/receipt.mts'
import type {
  NpmArtifactReceiptExpectation,
  NpmArtifactReceiptFiles,
} from '../../../../../../.vowen/scripts/npm/publish/artifact/receipt.mts'

const SOURCE_SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
const ARM64_SUBMISSION_ID = '11111111-2222-4333-8444-555555555555'
const X64_SUBMISSION_ID = 'aaaaaaaa-bbbb-4ccc-9ddd-eeeeeeeeeeee'

const EXPECTED: NpmArtifactReceiptExpectation = {
  appleTeamId: 'TEAM123456',
  packageName: '@vowen/cli',
  packageVersion: '1.2.3',
  repository: 'vowen-org/vowen',
  runAttempt: 2,
  runId: 501,
  sourceSha: SOURCE_SHA,
  workflowPath: '.github/workflows/release-npm.yml',
}

const FILES: NpmArtifactReceiptFiles = {
  darwinBinaries: {
    'darwin-arm64': Buffer.from('arm64-binary'),
    'darwin-x64': Buffer.from('x64-binary'),
  },
  package: Buffer.from('package-tgz-bytes'),
  verifier: Buffer.from('verifier-mjs-bytes'),
}

function sha256Hex(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function makeSigningRecord(
  target: 'darwin-arm64' | 'darwin-x64',
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    hardenedRuntime: true,
    notarizationStatus: 'Accepted',
    sha256: sha256Hex(FILES.darwinBinaries[target]),
    submissionId:
      target === 'darwin-arm64' ? ARM64_SUBMISSION_ID : X64_SUBMISSION_ID,
    target,
    teamId: EXPECTED.appleTeamId,
    verified: true,
    ...overrides,
  }
}

function makeValidReceipt(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    appleTeamId: EXPECTED.appleTeamId,
    darwinSigning: [
      makeSigningRecord('darwin-arm64'),
      makeSigningRecord('darwin-x64'),
    ],
    packageName: EXPECTED.packageName,
    packageSha256: sha256Hex(FILES.package),
    packageVersion: EXPECTED.packageVersion,
    repository: EXPECTED.repository,
    runAttempt: EXPECTED.runAttempt,
    runId: EXPECTED.runId,
    schemaVersion: 1,
    sourceSha: EXPECTED.sourceSha,
    verifierSha256: sha256Hex(FILES.verifier),
    workflowPath: EXPECTED.workflowPath,
    ...overrides,
  }
}

test('validateNpmArtifactReceiptExpectation accepts valid expectations and rejects invalid fields', () => {
  validateNpmArtifactReceiptExpectation(EXPECTED)
  validateNpmArtifactReceiptExpectation({
    ...EXPECTED,
    packageName: 'vowen_pkg-1.0~beta',
  })

  for (const invalid of [
    { ...EXPECTED, repository: 'invalid' },
    { ...EXPECTED, runId: 0 },
    { ...EXPECTED, runAttempt: 0 },
    { ...EXPECTED, packageName: '' },
    { ...EXPECTED, packageName: 'a'.repeat(215) },
    { ...EXPECTED, packageName: 'invalid package!' },
    { ...EXPECTED, packageName: 123 as unknown as string },
    { ...EXPECTED, packageVersion: 'not-a-semver' },
    { ...EXPECTED, appleTeamId: 'team123456' },
    { ...EXPECTED, appleTeamId: 'SHORT' },
  ]) {
    assert.throws(
      () => validateNpmArtifactReceiptExpectation(invalid),
      /Invalid npm artifact receipt\./,
    )
  }
})

test('validateNpmArtifactReceipt validates receipt structure, digests, and darwin signing records', () => {
  const validated = validateNpmArtifactReceipt(
    makeValidReceipt(),
    EXPECTED,
    FILES,
  )
  assert.deepEqual(validated, {
    darwinSigning: [
      {
        sha256: sha256Hex(FILES.darwinBinaries['darwin-arm64']),
        submissionId: ARM64_SUBMISSION_ID,
        target: 'darwin-arm64',
        teamId: EXPECTED.appleTeamId,
      },
      {
        sha256: sha256Hex(FILES.darwinBinaries['darwin-x64']),
        submissionId: X64_SUBMISSION_ID,
        target: 'darwin-x64',
        teamId: EXPECTED.appleTeamId,
      },
    ],
    packageSha256: sha256Hex(FILES.package),
    runAttempt: EXPECTED.runAttempt,
    runId: EXPECTED.runId,
    sourceSha: EXPECTED.sourceSha,
    verifierSha256: sha256Hex(FILES.verifier),
  })

  // Missing or extra top-level keys.
  const missingKey = makeValidReceipt()
  delete missingKey['workflowPath']
  const extraKey = makeValidReceipt({ extra: true })

  for (const badReceipt of [
    null,
    [],
    'receipt',
    missingKey,
    extraKey,
    makeValidReceipt({ schemaVersion: 2 }),
    makeValidReceipt({ repository: 'other/repo' }),
    makeValidReceipt({ workflowPath: '.github/workflows/other.yml' }),
    makeValidReceipt({ sourceSha: 'b'.repeat(40) }),
    makeValidReceipt({ packageName: 'other' }),
    makeValidReceipt({ packageVersion: '2.0.0' }),
    makeValidReceipt({ appleTeamId: 'OTHER12345' }),
    makeValidReceipt({ runId: 0 }),
    makeValidReceipt({ runId: 999 }),
    makeValidReceipt({ runAttempt: 0 }),
    makeValidReceipt({ runAttempt: 9 }),
    makeValidReceipt({ packageSha256: 'not-sha' }),
    makeValidReceipt({ packageSha256: '0'.repeat(64) }),
    makeValidReceipt({ verifierSha256: 'not-sha' }),
    makeValidReceipt({ verifierSha256: '0'.repeat(64) }),
    makeValidReceipt({ darwinSigning: 'not-array' }),
    makeValidReceipt({ darwinSigning: [makeSigningRecord('darwin-arm64')] }),
  ]) {
    assert.throws(
      () => validateNpmArtifactReceipt(badReceipt, EXPECTED, FILES),
      /Invalid npm artifact receipt\./,
    )
  }

  // Invalid signing entries.
  const missingSigningKey = makeSigningRecord('darwin-arm64')
  delete missingSigningKey['verified']

  for (const badSigning of [
    [null, makeSigningRecord('darwin-x64')],
    [missingSigningKey, makeSigningRecord('darwin-x64')],
    [
      makeSigningRecord('darwin-arm64', { extra: 1 }),
      makeSigningRecord('darwin-x64'),
    ],
    [
      makeSigningRecord('darwin-arm64', { target: 'linux-x64' }),
      makeSigningRecord('darwin-x64'),
    ],
    [
      makeSigningRecord('darwin-arm64', { sha256: 'bad' }),
      makeSigningRecord('darwin-x64'),
    ],
    [
      makeSigningRecord('darwin-arm64', { sha256: '0'.repeat(64) }),
      makeSigningRecord('darwin-x64'),
    ],
    [
      makeSigningRecord('darwin-arm64', { teamId: 'OTHER12345' }),
      makeSigningRecord('darwin-x64'),
    ],
    [
      makeSigningRecord('darwin-arm64', { verified: false }),
      makeSigningRecord('darwin-x64'),
    ],
    [
      makeSigningRecord('darwin-arm64', { hardenedRuntime: false }),
      makeSigningRecord('darwin-x64'),
    ],
    [
      makeSigningRecord('darwin-arm64', { notarizationStatus: 'In Progress' }),
      makeSigningRecord('darwin-x64'),
    ],
    [
      makeSigningRecord('darwin-arm64', { submissionId: 'not-a-uuid' }),
      makeSigningRecord('darwin-x64'),
    ],
    // Duplicate darwin target.
    [makeSigningRecord('darwin-arm64'), makeSigningRecord('darwin-arm64')],
  ]) {
    assert.throws(
      () =>
        validateNpmArtifactReceipt(
          makeValidReceipt({ darwinSigning: badSigning }),
          EXPECTED,
          FILES,
        ),
      /Invalid npm artifact receipt\./,
    )
  }
})
