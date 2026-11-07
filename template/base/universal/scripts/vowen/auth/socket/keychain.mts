import process from 'node:process'
import {
  getKeychainAddon,
  writeSecretBiometric,
} from '@fleet/lib-stable/secrets/addon'
import { writeSecret } from '../keychain/store.mts'
import { writeMacOSKeychainCredential } from '../keychain/write.mts'
import { CredentialOperationError } from '../operation-error.mts'
import { withCredentialKeychainPrompt } from '../keychain-prompt.mts'
import type { CredentialAddress } from '../types.mts'

export async function writeKeelManagedCredential(
  entry: CredentialAddress & { value: string },
): Promise<void> {
  if (process.platform === 'darwin') {
    await withCredentialKeychainPrompt(async () => {
      if (!getKeychainAddon()) {
        await writeMacOSKeychainCredential(entry)
      } else if (!writeSecretBiometric(entry, entry.value)) {
        throw new CredentialOperationError('native-keychain-unavailable')
      }
    })
    return
  }
  await writeSecret(entry)
}
