import process from 'node:process'

import { promptFnoxCredential, readFnoxCredential } from './fnox-store.mts'

export interface CredentialSetupDependencies {
  readonly terminal: () => boolean
  readonly setup: (bindingId: string) => Promise<number> | number
}

export interface CredentialImporterOptions {
  readonly dependencies?: CredentialSetupDependencies | undefined
  readonly source?: 'one-password' | undefined
}

const DEFAULT_CREDENTIAL_SETUP_DEPENDENCIES: CredentialSetupDependencies = {
  terminal: () => Boolean(process.stdin.isTTY && process.stderr.isTTY),
  setup: bindingId => promptFnoxCredential(bindingId),
}

export function credentialImporter(
  options: CredentialImporterOptions = {},
): (environment: string, bindingId: string) => Promise<number> {
  const dependencies =
    options.dependencies ?? DEFAULT_CREDENTIAL_SETUP_DEPENDENCIES
  if (!dependencies.terminal()) {
    throw new Error(
      'Credential setup requires a foreground terminal. Where: setup:credentials. Saw redirected input or output; wanted attended setup. Fix: run the command in your terminal.',
    )
  }
  return async (_environment, bindingId) => await dependencies.setup(bindingId)
}

export async function verifyImportedCredential(
  _environment: string,
  bindingId: string,
): Promise<number> {
  return readFnoxCredential(bindingId) ? 0 : 1
}
