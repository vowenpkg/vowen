/*
 * @file THE keel macOS notarization path, the companion to `apple-sign.mts`
 *
 *   - submits a Mach-O binary to Apple's notary service (`xcrun notarytool`) so
 *     Gatekeeper's online check passes when the binary is downloaded. Every
 *     member notarizes through this module rather than a local copy, the same
 *     `single-source-of-truth` reasoning as the signing path: node-smol's build
 *     output, keel-cli's SEA binary, sdxgen once perry compiles it, depsight,
 *     and the Swift macOS apps agents-sleep-preventer and megaphone all submit
 *     through `notarizeMachO`. Notarization self-skips (returns `false`, logs,
 *     does not throw) when neither a complete App Store Connect API key nor a
 *     complete Apple ID credential set is available, so a
 *     machine without Apple notarization credentials is
 *     unaffected - it just never notarizes, the same fail-open shape
 *     `developerIdSign` uses for a missing keychain identity. A bare Mach-O
 *     binary CANNOT be stapled - `xcrun stapler` only attaches a notarization
 *     ticket to an app bundle, disk image, or installer package. Notarizing a
 *     bare Mach-O still registers its hash with Apple, so Gatekeeper's online
 *     check (`spctl`/`assess`) passes on first run even though no ticket is
 *     ever embedded in the file itself.
 */

import { chmodSync, mkdtempSync, promises as fs, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { safeDelete, safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

import { REPO_ROOT } from './paths.mts'
import { captureAppleCommand } from './registry/apple/capture.mts'

const logger = getDefaultLogger()

/**
 * Credentials used to authenticate `notarytool`.
 */
export interface AppStoreConnectNotarizeCredentials {
  issuerId: string
  keyId: string
  keyPath: string
}

export interface AppleIdNotarizeCredentials {
  appleId: string
  password: string
  teamId: string
}

export type NotarizeCredentials =
  | AppStoreConnectNotarizeCredentials
  | AppleIdNotarizeCredentials

export interface NotarytoolSubmitResult {
  id?: string | undefined
  status?: string | undefined
}

export interface AppleNotarizationReceipt {
  submissionId: string
  status: 'Accepted'
}

const NOTARIZATION_FAILURE = [
  'What:  Apple notarization failed.',
  'Where: the Apple notary service.',
  'Saw:   no accepted submission with a valid UUID; wanted an accepted receipt.',
  'Fix:   verify Apple notarization credentials and inspect the submission in App Store Connect.',
].join('\n')
const NOTARIZATION_CLEANUP_FAILURE =
  'Cannot remove temporary Apple notarization files.'
const NOTARIZATION_CREDENTIAL_FAILURE =
  'Cannot prepare temporary Apple notarization credentials.'
const NOTARY_SUBMISSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

export function isNotarytoolSubmitResult(
  value: unknown,
): value is NotarytoolSubmitResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    ('id' in value || 'status' in value)
  )
}

/**
 * Notarize a bare Mach-O binary with Apple's notary service. `notarytool`
 * only accepts zips, app bundles, disk images, or installer packages, so a
 * bare Mach-O is zipped with `ditto` first. Skips gracefully (returns
 * `false`) on non-macOS or when no credentials are available, so this is
 * safe to call from a build pipeline without Apple notarization credentials.
 * `credentials` defaults to
 * {@link readNotarizeCredentialsFromEnv} when omitted.
 */
export async function notarizeMachO(
  binaryPath: string,
  credentials?: NotarizeCredentials | undefined,
): Promise<AppleNotarizationReceipt | false> {
  if (process.platform !== 'darwin') {
    return false
  }

  const ownsCredentials = credentials === undefined
  let resolvedCredentials: NotarizeCredentials | undefined
  try {
    resolvedCredentials = credentials ?? readNotarizeCredentialsFromEnv()
  } catch {
    throw new Error(NOTARIZATION_FAILURE)
  }

  if (!resolvedCredentials) {
    logger.info(
      'Notarization skipped: Apple notarization credentials are not complete.',
    )
    return false
  }

  let zipDir: string | undefined
  try {
    zipDir = await fs.mkdtemp(path.join(os.tmpdir(), 'notarize-zip-'))
    const zipPath = path.join(zipDir, `${path.basename(binaryPath)}.zip`)
    // A bare Mach-O cannot be submitted directly; notarytool requires a zip,
    // app bundle, disk image, or installer package.
    const zipResult = await captureAppleCommand(
      'ditto',
      ['-c', '-k', binaryPath, zipPath],
      REPO_ROOT,
      { timeoutMs: 30_000, maxBytes: 1024 * 1024 },
    )
    if (zipResult.code !== 0) {
      throw new Error(NOTARIZATION_FAILURE)
    }

    const submitResult = await captureAppleCommand(
      'xcrun',
      selectNotarytoolArgs(zipPath, resolvedCredentials),
      REPO_ROOT,
      { timeoutMs: 30 * 60_000, maxBytes: 1024 * 1024 },
    )
    if (submitResult.code !== 0) {
      throw new Error(NOTARIZATION_FAILURE)
    }
    const parsed = JSON.parse(submitResult.stdout) as unknown
    if (
      !isNotarytoolSubmitResult(parsed) ||
      parsed.status !== 'Accepted' ||
      typeof parsed.id !== 'string' ||
      !NOTARY_SUBMISSION_ID.test(parsed.id)
    ) {
      throw new Error(NOTARIZATION_FAILURE)
    }

    logger.info(`Notarization accepted (submission ${parsed.id})`)
    return { submissionId: parsed.id, status: 'Accepted' }
  } catch {
    throw new Error(NOTARIZATION_FAILURE)
  } finally {
    await cleanupNotarizationFiles(
      zipDir,
      ownsCredentials &&
        resolvedCredentials !== undefined &&
        isAppStoreConnectCredentials(resolvedCredentials)
        ? path.dirname(resolvedCredentials.keyPath)
        : undefined,
    )
  }
}

async function cleanupNotarizationFiles(
  zipDir: string | undefined,
  keyDir: string | undefined,
): Promise<void> {
  let cleanupFailed = false
  const directories = [zipDir, keyDir]
  for (let index = 0, { length } = directories; index < length; index += 1) {
    const directory = directories[index]
    if (directory !== undefined) {
      try {
        await safeDelete(directory)
      } catch {
        cleanupFailed = true
      }
    }
  }
  if (cleanupFailed) {
    throw new Error(NOTARIZATION_CLEANUP_FAILURE)
  }
}

/**
 * Read notary credentials from the environment. A complete App Store Connect
 * set takes precedence. Otherwise, a complete Apple ID set is returned.
 * Partial sets return `undefined`. Only App Store Connect credentials create
 * a temporary `0600` key file.
 */
export function readNotarizeCredentialsFromEnv():
  | NotarizeCredentials
  | undefined {
  const environment = readNotarizeCredentialEnvironment()
  if (hasCompleteAppleConnectCredentials(environment)) {
    const { keyId, issuerId, keyB64 } = environment
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'notarize-key-'))
    const keyPath = path.join(tmpDir, 'AuthKey.p8')
    try {
      writeFileSync(keyPath, Buffer.from(keyB64.trim(), 'base64'), {
        mode: 0o600,
      })
      chmodSync(keyPath, 0o600)
    } catch {
      try {
        safeDeleteSync(tmpDir)
      } catch {
        throw new Error(NOTARIZATION_CREDENTIAL_FAILURE)
      }
      throw new Error(NOTARIZATION_CREDENTIAL_FAILURE)
    }

    return { issuerId: issuerId.trim(), keyId: keyId.trim(), keyPath }
  }
  if (hasCompleteAppleIdCredentials(environment)) {
    const { appleId, password, teamId } = environment
    return { appleId: appleId.trim(), password, teamId: teamId.trim() }
  }
  return undefined
}

export function hasNotarizeCredentialsInEnv(): boolean {
  const environment = readNotarizeCredentialEnvironment()
  return (
    hasCompleteAppleConnectCredentials(environment) ||
    hasCompleteAppleIdCredentials(environment)
  )
}

interface NotarizeCredentialEnvironment {
  keyId: string | undefined
  issuerId: string | undefined
  keyB64: string | undefined
  appleId: string | undefined
  password: string | undefined
  teamId: string | undefined
}

interface CompleteAppleConnectEnvironment extends NotarizeCredentialEnvironment {
  keyId: string
  issuerId: string
  keyB64: string
}

interface CompleteAppleIdEnvironment extends NotarizeCredentialEnvironment {
  appleId: string
  password: string
  teamId: string
}

function readNotarizeCredentialEnvironment(): NotarizeCredentialEnvironment {
  return {
    keyId: getEnvValue('APPLE_ASC_KEY_ID')?.trim(),
    issuerId: getEnvValue('APPLE_ASC_ISSUER_ID')?.trim(),
    keyB64: getEnvValue('APPLE_ASC_KEY_P8_B64')?.trim(),
    appleId: getEnvValue('APPLE_ID')?.trim(),
    password: getEnvValue('APPLE_APP_SPECIFIC_PASSWORD'),
    teamId: getEnvValue('APPLE_TEAM_ID')?.trim(),
  }
}

function hasCompleteAppleConnectCredentials(
  environment: NotarizeCredentialEnvironment,
): environment is CompleteAppleConnectEnvironment {
  return (
    isNonBlank(environment.keyId) &&
    isNonBlank(environment.issuerId) &&
    isNonBlank(environment.keyB64)
  )
}

function hasCompleteAppleIdCredentials(
  environment: NotarizeCredentialEnvironment,
): environment is CompleteAppleIdEnvironment {
  return (
    isNonBlank(environment.appleId) &&
    isNonBlank(environment.password) &&
    isNonBlank(environment.teamId)
  )
}

function isNonBlank(value: string | undefined): value is string {
  return value !== undefined && value.trim().length > 0
}

function isAppStoreConnectCredentials(
  credentials: NotarizeCredentials,
): credentials is AppStoreConnectNotarizeCredentials {
  return 'keyPath' in credentials
}

/**
 * Build the `notarytool submit` argument list, spawned via `xcrun`. A pure
 * function - no filesystem or process access - so it is directly
 * unit-testable without spawning `xcrun`.
 */
export function selectNotarytoolArgs(
  zipPath: string,
  credentials: NotarizeCredentials,
): string[] {
  const authArgs = isAppStoreConnectCredentials(credentials)
    ? [
        '--key',
        credentials.keyPath,
        '--key-id',
        credentials.keyId,
        '--issuer',
        credentials.issuerId,
      ]
    : [
        '--apple-id',
        credentials.appleId,
        '--password',
        credentials.password,
        '--team-id',
        credentials.teamId,
      ]

  return [
    'notarytool',
    'submit',
    zipPath,
    ...authArgs,
    '--wait',
    '--output-format',
    'json',
  ]
}
