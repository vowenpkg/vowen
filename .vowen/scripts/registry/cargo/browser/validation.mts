import { fetchCratesGitHubConfigs } from '../trusted-publisher-http.mts'
import {
  normalizeCratesCredentialNames,
  persistCratesBrowserCredential,
  validateCratesCredentialEnvelope,
} from './store.mts'
import type { CratesBrowserCredentialInput } from './store.mts'

export async function storeCratesBrowserCredential(
  input: CratesBrowserCredentialInput,
  dependencies: {
    list?: typeof fetchCratesGitHubConfigs | undefined
    persist?: typeof persistCratesBrowserCredential | undefined
    now?: (() => number) | undefined
  } = {},
): Promise<void> {
  const now = (dependencies.now ?? Date.now)()
  const envelope = validateCratesCredentialEnvelope(
    {
      ...input,
      crates: normalizeCratesCredentialNames(input.crates),
      schemaVersion: 1,
      permissions: ['trusted-publishing'],
      createdAt: new Date(now).toISOString(),
    },
    now,
  )
  if (Date.parse(envelope.expiresAt) <= now) {
    throw Object.assign(
      new Error(
        'Crates credential expired. Where: browser issuance. Saw an expired credential; wanted a future expiry. Fix: retry browser authentication.',
      ),
      { code: 'CRATES_CREDENTIAL_EXPIRED' },
    )
  }
  try {
    for (const crate of envelope.crates) {
      await (dependencies.list ?? fetchCratesGitHubConfigs)(
        crate,
        envelope.token,
      )
    }
    await (dependencies.persist ?? persistCratesBrowserCredential)(envelope)
  } catch {
    throw Object.assign(
      new Error(
        'Crates credential storage failed. Where: permission verification or managed Keychain. Saw an unverified result; wanted verified scoped storage. Fix: restore registry and Keychain access, then retry browser authentication.',
      ),
      { code: 'CRATES_CREDENTIAL_STORAGE_FAILED' },
    )
  }
}
