import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { safeDelete } from '@fleet/lib-stable/fs/safe'

import { parseSigningIdentityHash } from '../../../apple-sign.mts'
import { REPO_ROOT } from '../../../paths.mts'
import { captureAppleCommand } from '../capture.mts'
import { runApplePrivateCommand } from '../util.mts'
import {
  decodeAppleSigningCertificate,
  parseAppleKeychainSearchList,
} from './validate.mts'

export interface TemporaryAppleKeychainConfig {
  certificateBase64: string
  p12Password: string
  identityLabel: string
  platform?: NodeJS.Platform | undefined
  tempRoot?: string | undefined
  runPrivate?: typeof runApplePrivateCommand | undefined
  capture?: AppleKeychainCapture | undefined
}

export type AppleKeychainCapture = (
  cmd: string,
  args: string[],
  cwd: string,
) => Promise<{ code: number; stdout: string }>

const KEYCHAIN_FAILURE = 'Unable to prepare temporary Apple signing keychain.'
const CLEANUP_FAILURE = 'Unable to clean up temporary Apple signing keychain.'
// Require the Developer ID Application label and its ten-character team ID.
const IDENTITY_LABEL = /^Developer ID Application: .+ \([A-Z0-9]{10}\)$/u
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u

function validateAppleKeychainConfig(
  config: TemporaryAppleKeychainConfig,
): void {
  if (
    (config.platform ?? process.platform) !== 'darwin' ||
    typeof config.p12Password !== 'string' ||
    CONTROL_CHARACTERS.test(config.p12Password) ||
    !IDENTITY_LABEL.test(config.identityLabel) ||
    CONTROL_CHARACTERS.test(config.identityLabel)
  ) {
    throw new Error(KEYCHAIN_FAILURE)
  }
}

export async function withTemporaryAppleKeychain<T>(
  config: TemporaryAppleKeychainConfig,
  callback: (identityHash: string) => Promise<T> | T,
): Promise<T> {
  validateAppleKeychainConfig(config)
  const runPrivate = config.runPrivate ?? runApplePrivateCommand
  const capture = config.capture ?? captureAppleCommand
  const cwd = REPO_ROOT
  const certificate = decodeAppleSigningCertificate(config.certificateBase64)
  const scratchRoot = config.tempRoot ?? os.tmpdir()
  const cleanup: Array<() => Promise<void>> = []
  let primaryError: unknown
  let result: T

  try {
    const listResult = await capture(
      'security',
      ['list-keychains', '-d', 'user'],
      cwd,
    )
    if (listResult.code !== 0) {
      throw new Error(KEYCHAIN_FAILURE)
    }
    const originalSearchList = parseAppleKeychainSearchList(listResult.stdout)
    const scratchDirectory = await fs.mkdtemp(
      path.join(scratchRoot, 'apple-keychain-'),
    )
    cleanup.push(async () => {
      await safeDelete(scratchDirectory)
    })
    await fs.chmod(scratchDirectory, 0o700)
    const keychainName = `temporary-${crypto.randomBytes(16).toString('hex')}.keychain-db`
    const keychainPath = path.join(scratchDirectory, keychainName)
    const certificatePath = path.join(
      scratchDirectory,
      'signing-certificate.p12',
    )
    const keychainPassword = crypto.randomBytes(32).toString('base64url')
    await fs.writeFile(certificatePath, certificate, {
      flag: 'wx',
      mode: 0o600,
    })

    cleanup.push(() =>
      requireSuccess(
        runPrivate('security', ['delete-keychain', keychainPath], cwd),
      ),
    )
    // Creating a keychain can change the search list even when creation fails.
    cleanup.push(() =>
      requireSuccess(
        runPrivate(
          'security',
          ['list-keychains', '-d', 'user', '-s', ...originalSearchList],
          cwd,
        ),
      ),
    )
    await requireSuccess(
      runPrivate(
        'security',
        ['create-keychain', '-p', keychainPassword, keychainPath],
        cwd,
      ),
    )
    await requireSuccess(
      runPrivate(
        'security',
        ['unlock-keychain', '-p', keychainPassword, keychainPath],
        cwd,
      ),
    )
    await requireSuccess(
      runPrivate(
        'security',
        [
          'import',
          certificatePath,
          '-k',
          keychainPath,
          '-P',
          config.p12Password,
          '-T',
          '/usr/bin/codesign',
        ],
        cwd,
      ),
    )
    await safeDelete(certificatePath)
    await requireSuccess(
      runPrivate(
        'security',
        [
          'set-key-partition-list',
          '-S',
          'apple-tool:,apple:,codesign:',
          '-s',
          '-k',
          keychainPassword,
          keychainPath,
        ],
        cwd,
      ),
    )

    const identityResult = await capture(
      'security',
      ['find-identity', '-v', '-p', 'codesigning', keychainPath],
      cwd,
    )
    if (identityResult.code !== 0) {
      throw new Error(KEYCHAIN_FAILURE)
    }
    const identityHash = parseSigningIdentityHash(
      identityResult.stdout,
      config.identityLabel,
    )
    if (!identityHash) {
      throw new Error(KEYCHAIN_FAILURE)
    }

    await requireSuccess(
      runPrivate(
        'security',
        [
          'list-keychains',
          '-d',
          'user',
          '-s',
          keychainPath,
          ...originalSearchList,
        ],
        cwd,
      ),
    )
    result = await callback(identityHash)
  } catch {
    primaryError = new Error(KEYCHAIN_FAILURE)
  } finally {
    let cleanupFailed = false
    for (let index = cleanup.length - 1; index >= 0; index -= 1) {
      try {
        await cleanup[index]!()
      } catch {
        cleanupFailed = true
      }
    }
    if (cleanupFailed && primaryError === undefined) {
      primaryError = new Error(CLEANUP_FAILURE)
    }
  }
  if (primaryError !== undefined) {
    throw primaryError
  }
  return result!
}

async function requireSuccess(
  command: Promise<{ code: number; stdout: string }>,
): Promise<void> {
  const result = await command
  if (result.code !== 0) {
    throw new Error(KEYCHAIN_FAILURE)
  }
}
