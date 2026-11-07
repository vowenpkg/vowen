import crypto from 'node:crypto'
import { isValidVersion } from '@fleet/lib-stable/versions/parse'
import { validateNpmArtifactExpectation } from './run.mts'

export interface NpmArtifactReceiptExpectation {
  runId: number
  runAttempt: number
  sourceSha: string
  repository: string
  workflowPath: string
  packageName: string
  packageVersion: string
  appleTeamId: string
}

export interface NpmArtifactReceiptFiles {
  package: Buffer
  verifier: Buffer
  darwinBinaries: Record<'darwin-arm64' | 'darwin-x64', Buffer>
}

export interface ValidatedNpmArtifactReceipt {
  runId: number
  runAttempt: number
  sourceSha: string
  packageSha256: string
  verifierSha256: string
  darwinSigning: Array<{
    target: 'darwin-arm64' | 'darwin-x64'
    sha256: string
    teamId: string
    submissionId: string
  }>
}

const RECEIPT_KEYS = new Set([
  'appleTeamId',
  'darwinSigning',
  'packageName',
  'packageSha256',
  'packageVersion',
  'repository',
  'runAttempt',
  'runId',
  'schemaVersion',
  'sourceSha',
  'verifierSha256',
  'workflowPath',
])
const SIGNING_KEYS = new Set([
  'hardenedRuntime',
  'notarizationStatus',
  'sha256',
  'submissionId',
  'target',
  'teamId',
  'verified',
])
const DARWIN_TARGET_COUNT = 2

function isNpmArtifactPackageName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 214 &&
    /^(?:@[a-z\d][a-z\d._~-]*\/)?[a-z\d][a-z\d._~-]*$/iu.test(value)
  )
}

export function validateNpmArtifactReceiptExpectation(
  expected: NpmArtifactReceiptExpectation,
): void {
  try {
    validateNpmArtifactExpectation(expected)
  } catch {
    throw new Error('Invalid npm artifact receipt.')
  }
  if (
    !isPositiveSafeNpmArtifactNumber(expected.runId) ||
    !isPositiveSafeNpmArtifactNumber(expected.runAttempt) ||
    !isNpmArtifactPackageName(expected.packageName) ||
    !isValidVersion(expected.packageVersion) ||
    !/^[A-Z\d]{10}$/u.test(expected.appleTeamId)
  ) {
    throw new Error('Invalid npm artifact receipt.')
  }
}

function isNpmArtifactRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactNpmArtifactKeys(
  value: Record<string, unknown>,
  expected: Set<string>,
): boolean {
  const keys = Object.keys(value)
  return keys.length === expected.size && keys.every(key => expected.has(key))
}

function isPositiveSafeNpmArtifactNumber(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0
}

function isNpmArtifactSha256(value: unknown): value is string {
  // Receipt file digests use the lowercase hexadecimal SHA-256 form.
  return typeof value === 'string' && /^[a-f\d]{64}$/u.test(value)
}

function getNpmArtifactSha256(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function isNpmArtifactSubmissionId(value: unknown): value is string {
  // Apple notarization submission identifiers use UUID text.
  return (
    typeof value === 'string' &&
    /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu.test(
      value,
    )
  )
}

function isDarwinArtifactTarget(
  value: unknown,
): value is 'darwin-arm64' | 'darwin-x64' {
  return value === 'darwin-arm64' || value === 'darwin-x64'
}

interface NpmArtifactSigningRecord extends Record<string, unknown> {
  target: 'darwin-arm64' | 'darwin-x64'
  sha256: string
  submissionId: string
}

function isValidNpmArtifactSigningRecord(
  value: unknown,
  files: NpmArtifactReceiptFiles,
  appleTeamId: string,
): value is NpmArtifactSigningRecord {
  if (
    !isNpmArtifactRecord(value) ||
    !hasExactNpmArtifactKeys(value, SIGNING_KEYS)
  ) {
    return false
  }
  const target = value['target']
  const digest = value['sha256']
  const submissionId = value['submissionId']
  if (!isDarwinArtifactTarget(target)) {
    return false
  }
  return (
    isNpmArtifactSha256(digest) &&
    digest === getNpmArtifactSha256(files.darwinBinaries[target]) &&
    value['teamId'] === appleTeamId &&
    value['verified'] === true &&
    value['hardenedRuntime'] === true &&
    value['notarizationStatus'] === 'Accepted' &&
    isNpmArtifactSubmissionId(submissionId)
  )
}

function validateNpmArtifactSigningRecords(
  value: unknown,
  files: NpmArtifactReceiptFiles,
  appleTeamId: string,
): ValidatedNpmArtifactReceipt['darwinSigning'] | undefined {
  if (!Array.isArray(value) || value.length !== DARWIN_TARGET_COUNT) {
    return undefined
  }
  const targets = new Set<string>()
  const signing: ValidatedNpmArtifactReceipt['darwinSigning'] = []
  for (const record of value) {
    if (!isValidNpmArtifactSigningRecord(record, files, appleTeamId)) {
      return undefined
    }
    if (targets.has(record.target)) {
      return undefined
    }
    targets.add(record.target)
    signing.push({
      target: record.target,
      sha256: record.sha256,
      teamId: appleTeamId,
      submissionId: record.submissionId,
    })
  }
  return signing
}

function hasExpectedNpmArtifactReceiptIdentity(
  value: Record<string, unknown>,
  expected: NpmArtifactReceiptExpectation,
): boolean {
  return (
    value['schemaVersion'] === 1 &&
    value['repository'] === expected.repository &&
    value['workflowPath'] === expected.workflowPath &&
    value['sourceSha'] === expected.sourceSha &&
    value['packageName'] === expected.packageName &&
    value['packageVersion'] === expected.packageVersion &&
    value['appleTeamId'] === expected.appleTeamId
  )
}

function hasExpectedNpmArtifactReceiptRun(
  value: Record<string, unknown>,
  expected: NpmArtifactReceiptExpectation,
): boolean {
  return (
    isPositiveSafeNpmArtifactNumber(value['runId']) &&
    isPositiveSafeNpmArtifactNumber(value['runAttempt']) &&
    value['runId'] === expected.runId &&
    value['runAttempt'] === expected.runAttempt
  )
}

function hasExpectedNpmArtifactFileDigests(
  value: Record<string, unknown>,
  files: NpmArtifactReceiptFiles,
): boolean {
  const packageSha256 = value['packageSha256']
  const verifierSha256 = value['verifierSha256']
  return (
    isNpmArtifactSha256(packageSha256) &&
    packageSha256 === getNpmArtifactSha256(files.package) &&
    isNpmArtifactSha256(verifierSha256) &&
    verifierSha256 === getNpmArtifactSha256(files.verifier)
  )
}

export function validateNpmArtifactReceipt(
  value: unknown,
  expected: NpmArtifactReceiptExpectation,
  files: NpmArtifactReceiptFiles,
): ValidatedNpmArtifactReceipt {
  validateNpmArtifactReceiptExpectation(expected)
  if (
    !isNpmArtifactRecord(value) ||
    !hasExactNpmArtifactKeys(value, RECEIPT_KEYS) ||
    !hasExpectedNpmArtifactReceiptIdentity(value, expected) ||
    !hasExpectedNpmArtifactReceiptRun(value, expected) ||
    !hasExpectedNpmArtifactFileDigests(value, files)
  ) {
    throw new Error('Invalid npm artifact receipt.')
  }
  const darwinSigning = validateNpmArtifactSigningRecords(
    value['darwinSigning'],
    files,
    expected.appleTeamId,
  )
  if (!darwinSigning) {
    throw new Error('Invalid npm artifact receipt.')
  }
  return {
    runId: expected.runId,
    runAttempt: expected.runAttempt,
    sourceSha: expected.sourceSha,
    packageSha256: getNpmArtifactSha256(files.package),
    verifierSha256: getNpmArtifactSha256(files.verifier),
    darwinSigning,
  }
}
