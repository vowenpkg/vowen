import { open } from 'node:fs/promises'
import path from 'node:path'

import { captureAppleCommand } from './capture.mts'
import { REPO_ROOT } from '../../paths.mts'

export interface AppleSignatureReceipt {
  teamId: string
  verified: true
  hardenedRuntime: true
}

export interface AppleSignatureOptions {
  platform?: NodeJS.Platform | undefined
  capture?: typeof captureAppleCommand | undefined
}

const MACH_O_MAGICS = new Set(['cefaedfe', 'cffaedfe', 'feedface', 'feedfacf'])

export function parseAppleSignatureEvidence(
  stderr: string,
  expectedTeamId: string,
): AppleSignatureReceipt {
  // A team identifier has ten uppercase letters or digits.
  if (!/^[A-Z0-9]{10}$/u.test(expectedTeamId)) {
    throw new Error('Apple signature evidence is invalid.')
  }
  // Match complete metadata lines and bound hexadecimal values to eight digits.
  const teamIdentifiers = stderr.match(/^TeamIdentifier=(.*)$/gmu) ?? []
  const codeDirectories = stderr.match(/^CodeDirectory(?: |$).*$/gmu) ?? []
  if (teamIdentifiers.length !== 1 || codeDirectories.length !== 1) {
    throw new Error('Apple signature evidence is incomplete or ambiguous.')
  }
  const teamId = teamIdentifiers[0]?.slice('TeamIdentifier='.length)
  const flagsTokens = codeDirectories[0]?.match(/\bflags=[^\s]+/gu) ?? []
  // A flags token is one to eight hexadecimal digits with optional display text.
  const flagsPattern = /^flags=0x([0-9a-fA-F]{1,8})(?:\([^()\s]*\))?$/u
  const flagsMatch =
    flagsTokens.length === 1
      ? flagsPattern.exec(flagsTokens[0] ?? '')
      : undefined
  if (
    teamId !== expectedTeamId ||
    !flagsMatch ||
    (Number.parseInt(flagsMatch[1] ?? '', 16) & 65_536) === 0
  ) {
    throw new Error(
      'Apple signature evidence does not match the expected signature.',
    )
  }
  return { teamId: expectedTeamId, verified: true, hardenedRuntime: true }
}

async function isThinMachO(binaryPath: string): Promise<boolean> {
  let handle
  try {
    handle = await open(binaryPath, 'r')
    const header = Buffer.alloc(4)
    const { bytesRead } = await handle.read(header, 0, 4, 0)
    return bytesRead === 4 && MACH_O_MAGICS.has(header.toString('hex'))
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

export async function verifyAppleSignature(
  binaryPath: string,
  expectedTeamId: string,
  options: AppleSignatureOptions = {},
): Promise<AppleSignatureReceipt> {
  const normalizedOptions = { __proto__: null, ...options }
  if ((normalizedOptions.platform ?? process.platform) !== 'darwin') {
    throw new Error('Apple signature verification requires macOS.')
  }
  if (typeof binaryPath !== 'string' || binaryPath.trim().length === 0) {
    throw new Error('Apple signature binary path is invalid.')
  }
  // A team identifier has ten uppercase letters or digits.
  if (!/^[A-Z0-9]{10}$/u.test(expectedTeamId)) {
    throw new Error('Apple signature team identifier is invalid.')
  }
  const resolvedBinaryPath = path.resolve(REPO_ROOT, binaryPath)
  if (!(await isThinMachO(resolvedBinaryPath))) {
    throw new Error('Apple signature binary must be a thin Mach-O file.')
  }

  const capture = normalizedOptions.capture ?? captureAppleCommand
  const requirement = `=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "${expectedTeamId}"`
  let verification
  try {
    verification = await capture(
      'codesign',
      [
        '--verify',
        '--strict',
        '--all-architectures',
        '-R',
        requirement,
        resolvedBinaryPath,
      ],
      REPO_ROOT,
      { timeoutMs: 30_000, maxBytes: 65_536 },
    )
  } catch {
    throw new Error('Apple signature verification command failed.')
  }
  if (verification.code !== 0) {
    throw new Error('Apple signature verification failed.')
  }

  let display
  try {
    display = await capture(
      'codesign',
      ['--display', '--verbose=4', resolvedBinaryPath],
      REPO_ROOT,
      { timeoutMs: 30_000, maxBytes: 65_536 },
    )
  } catch {
    throw new Error('Apple signature metadata command failed.')
  }
  if (display.code !== 0) {
    throw new Error('Apple signature metadata command failed.')
  }
  return parseAppleSignatureEvidence(display.stderr, expectedTeamId)
}
