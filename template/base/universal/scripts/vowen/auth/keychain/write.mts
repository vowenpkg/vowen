import { spawnSync } from '../../process/child-process.mts'

import { withCredentialKeychainPrompt } from '../keychain-prompt.mts'
import { CredentialOperationError } from '../operation-error.mts'
import type { CredentialAddress } from '../types.mts'

function quoteKeychainInput(value: string): string {
  if (!/^[\x20-\x7e]+$/u.test(value)) {
    throw new Error(
      'Keychain credential input is invalid. Where: Keychain stdin. Saw unsupported characters. Fix: capture a printable credential.',
    )
  }
  return `"${value.replace(/[\\"]/gu, '\\$&')}"`
}

export function buildMacOSKeychainWriteCommand(
  entry: CredentialAddress & { value: string },
  options: { allowAllApplications?: boolean | undefined } = {},
): string {
  const access = options.allowAllApplications === true ? ' -A' : ''
  const command = `add-generic-password -U${access} -a ${quoteKeychainInput(entry.account)} -s ${quoteKeychainInput(entry.service)} -w ${quoteKeychainInput(entry.value)}`
  if (command.length > 4094) {
    throw new Error(
      'Keychain credential input is too long. Where: Keychain stdin. Saw a command over 4094 bytes. Fix: capture a shorter credential.',
    )
  }
  return command
}

export async function writeMacOSKeychainCredential(
  entry: CredentialAddress & { value: string },
  options: { allowAllApplications?: boolean | undefined } = {},
): Promise<void> {
  await withCredentialKeychainPrompt(async () => {
    const command = buildMacOSKeychainWriteCommand(entry, options)
    try {
      const result = spawnSync('/usr/bin/security', ['-q', '-i'], {
        input: `${command}\n`,
        encoding: 'utf8',
        shell: false,
        stdio: 'pipe',
        maxBuffer: 8192,
      })
      if (result.status === 0 && result.error === undefined) {
        return
      }
    } catch {}
    throw new CredentialOperationError('keychain-write-failed')
  })
}
