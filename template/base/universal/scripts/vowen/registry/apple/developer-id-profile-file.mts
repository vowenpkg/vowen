import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { safeDelete } from '@fleet/lib-stable/fs/safe'

import { REPO_ROOT } from '../../paths.mts'
import { runApplePrivateCommand } from './util.mts'

import type { DeveloperIdProfileConfig } from './developer-id-profile-config.mts'
import type { DerSubjectFields } from './keychain-csr.mts'

export const GITHUB_SECRET_MAX_BYTES = 48 * 1024
export const PROFILE_DOCUMENT_MAX_BYTES = 1024 * 1024
export const PROFILE_INPUT_MAX_BYTES = GITHUB_SECRET_MAX_BYTES

export interface ProfileCertificateMetadata extends DerSubjectFields {
  expiresAt?: Date | undefined
  fingerprint?: string | undefined
}

export interface DeveloperIdProfileSummary {
  bundleIdentifier: string
  expiresAt: Date
  name: string
  sha256: string
  teamId: string
  uuid: string
}

export interface InspectedDeveloperIdProfile {
  bytes: Buffer
  summary: DeveloperIdProfileSummary
}

export interface DeveloperIdProfileSnapshot {
  sha256: string
  uuid: string
}

export class DeveloperIdProfileValidationError extends Error {
  readonly code = 'PROFILE_CONTENT_INVALID'
  readonly snapshot: DeveloperIdProfileSnapshot | undefined

  constructor(
    message: string,
    snapshot?: DeveloperIdProfileSnapshot | undefined,
  ) {
    super(message)
    this.name = 'DeveloperIdProfileValidationError'
    this.snapshot = snapshot
  }
}

type ProfileCommandRunner = (
  cmd: string,
  args: string[],
  cwd: string,
) => Promise<{ code: number; stdout: string }>

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
    ? value
    : undefined
}

function parseProfileDate(value: unknown): Date | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const result = new Date(value)
  return Number.isNaN(result.getTime()) ? undefined : result
}

function normalizeFingerprint(value: string | undefined): string | undefined {
  const normalized = value?.replaceAll(':', '').trim().toUpperCase()
  return normalized && /^[0-9A-F]{40}$/u.test(normalized)
    ? normalized
    : undefined
}

export function parseProfileCertificateMetadata(
  stdout: string,
): ProfileCertificateMetadata {
  const subject = stdout
    .split(/\r?\n/u)
    .find(line => line.startsWith('subject='))
  const fields: ProfileCertificateMetadata = {}
  if (subject) {
    const body = subject.replace(/^subject=\s*/u, '')
    const subjectParts = body.split(',')
    for (let index = 0; index < subjectParts.length; index += 1) {
      const part = subjectParts[index]!
      const [key, ...rest] = part.trim().split('=')
      const value = rest.join('=').trim()
      if (key?.trim() === 'CN') {
        fields.commonName = value
      } else if (key?.trim() === 'OU') {
        fields.organizationalUnit = value
      }
    }
  }
  const fingerprint = /SHA1 Fingerprint=(?<value>[^\r\n]+)/u.exec(stdout)
    ?.groups?.['value']
  fields.fingerprint = normalizeFingerprint(fingerprint)
  fields.expiresAt = parseProfileDate(
    /notAfter=(?<value>[^\r\n]+)/u.exec(stdout)?.groups?.['value'],
  )
  return fields
}

export function profileAuthorizesKeychainGroup(
  authorized: readonly string[],
  required: string,
  teamId: string,
): boolean {
  return authorized.some(entry => entry === required || entry === `${teamId}.*`)
}

function hasValidProfileMetadata(config: {
  creationDate: Date | undefined
  document: Record<string, unknown>
  expiresAt: Date | undefined
  name: unknown
  now: Date
  platform: string[] | undefined
  profileName: string
  teamId: string | undefined
  uuid: unknown
  wantedTeamId: string
}): boolean {
  return (
    config.teamId === config.wantedTeamId &&
    config.name === config.profileName &&
    typeof config.uuid === 'string' &&
    /^[0-9A-F-]{36}$/iu.test(config.uuid) &&
    config.expiresAt !== undefined &&
    config.expiresAt > config.now &&
    config.creationDate !== undefined &&
    config.creationDate <= config.now &&
    config.platform?.includes('OSX') === true &&
    config.document['ProvisionedDevices'] === undefined &&
    config.document['ProvisionsAllDevices'] === true
  )
}

function hasValidProfileEntitlements(config: {
  applicationIdentifier: unknown
  entitlementTeamId: unknown
  entitlements: Record<string, unknown> | undefined
  groups: string[] | undefined
  requiredGroups: readonly string[]
  teamId: string
  wantedAppIdentifier: string
}): boolean {
  return (
    config.applicationIdentifier === config.wantedAppIdentifier &&
    config.entitlementTeamId === config.teamId &&
    config.groups !== undefined &&
    config.requiredGroups.every(group =>
      profileAuthorizesKeychainGroup(config.groups!, group, config.teamId),
    ) &&
    config.entitlements?.['get-task-allow'] !== true &&
    config.entitlements?.['com.apple.security.get-task-allow'] !== true
  )
}

function readProfileValidationState(document: Record<string, unknown>): {
  applicationIdentifier: unknown
  creationDate: Date | undefined
  entitlementTeamId: unknown
  entitlements: Record<string, unknown> | undefined
  expiresAt: Date | undefined
  groups: string[] | undefined
  name: unknown
  platform: string[] | undefined
  teamId: string | undefined
  teamIdentifierCount: number
  uuid: unknown
} {
  const entitlements = asRecord(document['Entitlements'])
  const teamIdentifiers = stringArray(document['TeamIdentifier'])
  return {
    applicationIdentifier: entitlements?.['com.apple.application-identifier'],
    creationDate: parseProfileDate(document['CreationDate']),
    entitlementTeamId: entitlements?.['com.apple.developer.team-identifier'],
    entitlements,
    expiresAt: parseProfileDate(document['ExpirationDate']),
    groups: stringArray(entitlements?.['keychain-access-groups']),
    name: document['Name'],
    platform: stringArray(document['Platform']),
    teamId: teamIdentifiers?.[0],
    teamIdentifierCount: teamIdentifiers?.length ?? 0,
    uuid: document['UUID'],
  }
}

function hasMatchingProfileCertificate(config: {
  certificates: readonly ProfileCertificateMetadata[]
  identityFingerprint: string | undefined
  now: Date
  teamId: string | undefined
}): boolean {
  const valid = config.certificates.filter(
    certificate =>
      certificate.commonName?.startsWith('Developer ID Application: ') &&
      certificate.organizationalUnit === config.teamId &&
      certificate.expiresAt !== undefined &&
      certificate.expiresAt > config.now &&
      certificate.fingerprint !== undefined,
  )
  return config.identityFingerprint
    ? valid.some(
        certificate => certificate.fingerprint === config.identityFingerprint,
      )
    : valid.length > 0
}

export function validateDeveloperIdProfileDocument(config: {
  certificates: readonly ProfileCertificateMetadata[]
  document: unknown
  expected: DeveloperIdProfileConfig
  identityFingerprint?: string | undefined
  now?: Date | undefined
  sha256: string
  teamId: string
}): DeveloperIdProfileSummary {
  const cfg = { __proto__: null, ...config } as typeof config
  const document = asRecord(cfg.document)
  if (!document) {
    throw new DeveloperIdProfileValidationError(
      'Developer ID profile validation failed. Where: the decoded provisioning profile. Saw metadata that does not match the configured team, App ID, entitlements, lifetime, distribution shape, or signing identity. Fix: create and download the exact Developer ID profile again.',
    )
  }
  const now = cfg.now ?? new Date()
  const state = readProfileValidationState(document)
  const teamId = state.teamId
  const wantedAppIdentifier = `${teamId}.${cfg.expected.bundleIdentifier}`
  const requiredGroups = cfg.expected.keychainAccessGroupSuffixes.map(
    suffix => `${teamId}.${suffix}`,
  )
  const identityFingerprint = normalizeFingerprint(cfg.identityFingerprint)
  const metadataValid =
    state.teamIdentifierCount === 1 &&
    hasValidProfileMetadata({
      creationDate: state.creationDate,
      document,
      expiresAt: state.expiresAt,
      name: state.name,
      now,
      platform: state.platform,
      profileName: cfg.expected.profileName,
      teamId,
      uuid: state.uuid,
      wantedTeamId: cfg.teamId,
    })
  const entitlementsValid =
    teamId !== undefined &&
    hasValidProfileEntitlements({
      applicationIdentifier: state.applicationIdentifier,
      entitlementTeamId: state.entitlementTeamId,
      entitlements: state.entitlements,
      groups: state.groups,
      requiredGroups,
      teamId,
      wantedAppIdentifier,
    })
  const matchingCertificate = hasMatchingProfileCertificate({
    certificates: cfg.certificates,
    identityFingerprint,
    now,
    teamId,
  })
  if (!metadataValid || !entitlementsValid || !matchingCertificate) {
    throw new DeveloperIdProfileValidationError(
      'Developer ID profile validation failed. Where: the decoded provisioning profile. Saw metadata that does not match the configured team, App ID, entitlements, lifetime, distribution shape, or signing identity. Fix: create and download the exact Developer ID profile again.',
      typeof state.uuid === 'string' && /^[0-9A-F-]{36}$/iu.test(state.uuid)
        ? { sha256: cfg.sha256, uuid: state.uuid }
        : undefined,
    )
  }
  return {
    bundleIdentifier: cfg.expected.bundleIdentifier,
    expiresAt: state.expiresAt!,
    name: state.name as string,
    sha256: cfg.sha256,
    teamId,
    uuid: state.uuid as string,
  }
}

async function readBoundedFile(
  file: string,
  maxBytes: number,
): Promise<Buffer> {
  // Preserve symlink metadata for rejection.
  // oxlint-disable-next-line keel/prefer-exists-sync -- preserve metadata
  const stats = await fs.lstat(file)
  if (!stats.isFile() || stats.isSymbolicLink() || stats.size > maxBytes) {
    throw new Error('Profile input is not a safe bounded regular file.')
  }
  return fs.readFile(file)
}

async function readProfileCertificates(config: {
  document: Record<string, unknown>
  run: ProfileCommandRunner
  tmpDir: string
}): Promise<ProfileCertificateMetadata[]> {
  const encoded = stringArray(config.document['DeveloperCertificates'])
  if (!encoded?.length) {
    return []
  }
  const out: ProfileCertificateMetadata[] = []
  for (let index = 0; index < encoded.length; index += 1) {
    const certificatePath = path.join(config.tmpDir, `certificate-${index}.der`)
    await fs.writeFile(
      certificatePath,
      Buffer.from(encoded[index]!, 'base64'),
      {
        mode: 0o600,
      },
    )
    const result = await config.run(
      '/usr/bin/openssl',
      [
        'x509',
        '-inform',
        'der',
        '-in',
        certificatePath,
        '-noout',
        '-subject',
        '-fingerprint',
        '-sha1',
        '-enddate',
      ],
      config.tmpDir,
    )
    if (result.code === 0) {
      out.push(parseProfileCertificateMetadata(result.stdout))
    }
  }
  return out
}

export async function inspectDeveloperIdProfile(config: {
  expected: DeveloperIdProfileConfig
  identityFingerprint?: string | undefined
  inputPath: string
  now?: Date | undefined
  run?: ProfileCommandRunner | undefined
  teamId: string
}): Promise<InspectedDeveloperIdProfile> {
  const cfg = { __proto__: null, ...config } as typeof config
  const inputPath = path.resolve(cfg.inputPath)
  if (path.extname(inputPath) !== '.provisionprofile') {
    throw new DeveloperIdProfileValidationError(
      'Profile input must use the .provisionprofile extension.',
    )
  }
  const bytes = await readBoundedFile(inputPath, PROFILE_INPUT_MAX_BYTES)
  if (
    Buffer.byteLength(bytes.toString('base64'), 'utf8') >
    GITHUB_SECRET_MAX_BYTES
  ) {
    throw new DeveloperIdProfileValidationError(
      'The encoded provisioning profile exceeds 48 KiB.',
    )
  }
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-profile-'))
  await fs.chmod(tmpDir, 0o700)
  const run = cfg.run ?? runApplePrivateCommand
  try {
    const plistPath = path.join(tmpDir, 'profile.plist')
    const jsonPath = path.join(tmpDir, 'profile.json')
    const decoded = await run(
      '/usr/bin/security',
      ['cms', '-D', '-i', inputPath, '-o', plistPath],
      tmpDir,
    )
    if (decoded.code !== 0) {
      throw new DeveloperIdProfileValidationError(
        'The provisioning profile CMS envelope is invalid.',
      )
    }
    await readBoundedFile(plistPath, PROFILE_DOCUMENT_MAX_BYTES)
    const converted = await run(
      '/usr/bin/plutil',
      ['-convert', 'json', '-o', jsonPath, plistPath],
      tmpDir,
    )
    if (converted.code !== 0) {
      throw new DeveloperIdProfileValidationError(
        'The provisioning profile plist is invalid.',
      )
    }
    const json = await readBoundedFile(jsonPath, PROFILE_DOCUMENT_MAX_BYTES)
    let document: unknown
    try {
      document = JSON.parse(json.toString('utf8')) as unknown
    } catch {
      throw new DeveloperIdProfileValidationError(
        'The provisioning profile plist JSON is invalid.',
      )
    }
    const record = asRecord(document)
    if (!record) {
      throw new DeveloperIdProfileValidationError(
        'The provisioning profile document is not an object.',
      )
    }
    const certificates = await readProfileCertificates({
      document: record,
      run,
      tmpDir,
    })
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
    return {
      bytes,
      summary: validateDeveloperIdProfileDocument({
        certificates,
        document,
        expected: cfg.expected,
        identityFingerprint: cfg.identityFingerprint,
        now: cfg.now,
        sha256,
        teamId: cfg.teamId,
      }),
    }
  } finally {
    await safeDelete(tmpDir)
  }
}

export async function exportDeveloperIdProfileSecret(config: {
  inspected: InspectedDeveloperIdProfile
  outputPath: string
  repoRoot?: string | undefined
}): Promise<string> {
  const outputPath = path.resolve(config.outputPath)
  const repoRoot = path.resolve(config.repoRoot ?? REPO_ROOT)
  const relative = path.relative(repoRoot, outputPath)
  if (
    relative === '' ||
    (!relative.startsWith('..') && !path.isAbsolute(relative))
  ) {
    throw new Error('Profile secret output must be outside the repository.')
  }
  const encoded = config.inspected.bytes.toString('base64')
  if (Buffer.byteLength(encoded, 'utf8') > GITHUB_SECRET_MAX_BYTES) {
    throw new Error('The encoded provisioning profile exceeds 48 KiB.')
  }
  await fs.mkdir(path.dirname(outputPath), { recursive: true, mode: 0o700 })
  await fs.writeFile(outputPath, encoded, { mode: 0o600 })
  await fs.chmod(outputPath, 0o600)
  return outputPath
}
