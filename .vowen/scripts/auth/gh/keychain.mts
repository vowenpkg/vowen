import { writeSecret } from '../keychain/store.mts'
import type { CredentialAddress } from '../types.mts'

export async function writeGhKeychainCredential(
  entry: CredentialAddress & { value: string },
): Promise<void> {
  try {
    await writeSecret(entry)
  } catch {
    throw new Error(
      'GitHub credential storage failed. Where: shared keychain store. Saw a failed write. Fix: unlock the Keychain and retry capture.',
    )
  }
}
