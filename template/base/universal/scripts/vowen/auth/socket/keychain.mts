import process from 'node:process'
import { writeSecretBiometric } from '../keychain/addon.mts'
import { writeSecret } from '../keychain/store.mts'
import { writeMacOSKeychainCredential } from '../keychain/write.mts'
import { withCredentialKeychainPrompt } from '../keychain-prompt.mts'
import type { CredentialAddress } from '../types.mts'

export async function writeKeelManagedCredential(
  entry: CredentialAddress & { value: string },
): Promise<void> {
  if (process.platform === 'darwin') {
    await withCredentialKeychainPrompt(async () => {
      if (!writeSecretBiometric(entry, entry.value)) {
        await writeMacOSKeychainCredential(entry)
      }
    })
    return
  }
  await writeSecret(entry)
}
