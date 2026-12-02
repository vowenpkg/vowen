import { writeSecret } from '../keychain/store.mts'
import type { CredentialAddress } from '../types.mts'

export async function writeVowenManagedCredential(
  entry: CredentialAddress & { value: string },
): Promise<void> {
  await writeSecret(entry)
}
