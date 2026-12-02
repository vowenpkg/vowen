import { AsyncLocalStorage } from 'node:async_hooks'
import process from 'node:process'

import { coordinateCredentialKeychainOperation } from './keychain/prompt/client.mts'

let promptContext: AsyncLocalStorage<boolean> | undefined

export async function withCredentialKeychainPrompt<T>(
  operation: () => Promise<T>,
): Promise<T> {
  return await runCredentialKeychainOperation(undefined, operation)
}

export async function withCredentialKeychainRead<T>(
  key: string,
  operation: () => Promise<T>,
): Promise<T> {
  return await runCredentialKeychainOperation(key, operation)
}

async function runCredentialKeychainOperation<T>(
  key: string | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  const context = (promptContext ??= new AsyncLocalStorage<boolean>())
  if (context.getStore() === true || process.platform !== 'darwin') {
    return await operation()
  }
  return await coordinateCredentialKeychainOperation(
    key,
    async () => await context.run(true, operation),
  )
}
