import {
  CredentialKeychainReadError,
  deleteSecret,
  readSecret,
  writeSecret,
} from '../auth/keychain/store.mts'
import { CredentialKeychainPromptCoordinationError } from '../auth/keychain/prompt/client.mts'
import { CredentialOperationError } from '../auth/operation-error.mts'

import {
  clearCredentialResolutionCache,
  withManagedCatalogCredentials,
} from '../auth/resolve.mts'
import type { ManagedCatalogCredential } from '../auth/resolve.mts'
import { revokeFireworksKey } from './fireworks-keys.mts'
import type { FireworksCredential } from './fireworks-keys.mts'

export async function saveFireworksCredential(
  credential: FireworksCredential,
  options: {
    read?: typeof readSecret | undefined
    write?: typeof writeSecret | undefined
    remove?: typeof deleteSecret | undefined
    revoke?: typeof revokeFireworksKey | undefined
    managed?:
      | (<T>(
          definitionIds: readonly string[],
          operation: (
            credentials: readonly ManagedCatalogCredential[],
          ) => Promise<T>,
        ) => Promise<T>)
      | undefined
  } = {},
): Promise<void> {
  const {
    read = readSecret,
    write = writeSecret,
    remove = deleteSecret,
    revoke = revokeFireworksKey,
    managed = async (definitionIds, operation) =>
      await withManagedCatalogCredentials(definitionIds, {}, operation),
  } = { __proto__: null, ...options } as typeof options
  const attempted: Array<{
    account: string
    service: string
    value: string
    previous: string | undefined
  }> = []
  try {
    await managed(
      ['fireworks-account-id', 'fireworks-api-key'],
      async credentials => {
        if (
          credentials.some(
            entry => entry.record.binding.realm !== credential.accountId,
          )
        ) {
          throw new Error(
            'Fireworks account does not match the selected credential realm. Fix: select the generated Fireworks account before saving its key.',
          )
        }
        const slots = credentials.map((entry, index) => ({
          __proto__: null,
          ...entry.address,
          value: index === 0 ? credential.accountId : credential.apiKey,
        }))
        for (let i = 0, { length } = slots; i < length; i += 1) {
          const slot = slots[i]!
          const previous = await read({
            service: slot.service,
            account: slot.account,
          })
          attempted.push({ ...slot, previous })
          await write({
            service: slot.service,
            account: slot.account,
            value: slot.value,
          })
          if (
            (await read({ service: slot.service, account: slot.account })) !==
            slot.value
          ) {
            throw new Error(
              'Fireworks credential storage did not confirm the new value.',
            )
          }
        }
      },
    )
  } catch (error) {
    const restored =
      !isCredentialAttentionError(error) &&
      (await restoreFireworksCredentials(attempted, { read, write, remove }))
    try {
      await revoke(credential)
    } catch {
      throw new Error(
        'Could not save or revoke the new Fireworks key. Remove the keel key in the Fireworks console, then retry login.',
      )
    }
    throw new Error(
      restored
        ? 'Could not save Fireworks credentials. The new key was revoked. Unlock the OS credential store and retry.'
        : 'Could not restore Fireworks credentials after a storage failure. The new key was revoked. Unlock the OS credential store and retry login.',
    )
  }
  clearCredentialResolutionCache()
}

async function restoreFireworksCredentials(
  attempted: ReadonlyArray<{
    account: string
    service: string
    value: string
    previous: string | undefined
  }>,
  config: {
    read: typeof readSecret
    write: typeof writeSecret
    remove: typeof deleteSecret
  },
): Promise<boolean> {
  let restored = true
  for (let i = attempted.length - 1; i >= 0; i -= 1) {
    const slot = attempted[i]!
    try {
      const address = { service: slot.service, account: slot.account }
      if ((await config.read(address)) !== slot.value) {
        continue
      }
      if (slot.previous === undefined) {
        await config.remove(address)
      } else {
        await config.write({ ...address, value: slot.previous })
      }
    } catch (error) {
      restored = false
      if (isCredentialAttentionError(error)) {
        break
      }
    }
  }
  return restored
}

function isCredentialAttentionError(error: unknown): boolean {
  return (
    error instanceof CredentialKeychainReadError ||
    error instanceof CredentialKeychainPromptCoordinationError ||
    error instanceof CredentialOperationError
  )
}
