import { clearCache, readSecret, writeSecret } from './keychain/store.mts'
import type { CredentialAddress } from './types.mts'
import type { CredentialWriteOptions } from './resolve.mts'
import { withCredentialKeychainPrompt } from './keychain-prompt.mts'

export async function persistManagedCredentialValue(
  address: CredentialAddress,
  value: string,
  options: CredentialWriteOptions = {},
): Promise<void> {
  const opts = { __proto__: null, ...options }
  const read = opts.read ?? readSecret
  const clear = opts.clear ?? clearCache
  // Keep read, write, and readback in one granted operation.
  await withCredentialKeychainPrompt(async () => {
    clear()
    if ((await read(address)) === value) {
      return
    }
    await (opts.write ?? writeSecret)({ ...address, value })
    clear()
    if ((await read(address)) !== value) {
      throw new Error(
        'Credential storage did not confirm the new value. Where: managed Keychain. Saw a missing or changed readback. Fix: unlock the selected Keychain and retry setup.',
      )
    }
  })
}
