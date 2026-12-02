import {
  CLAUDE_KEYCHAIN_ACCOUNT,
  CLAUDE_KEYCHAIN_SERVICE,
  credentialDefinition,
} from '../../auth/catalog.mts'
import { readSecret } from '../../auth/keychain/store.mts'
import { readCatalogCredential } from '../../auth/resolve.mts'

import type { CredentialAddress } from '../../auth/types.mts'

export { CLAUDE_KEYCHAIN_ACCOUNT, CLAUDE_KEYCHAIN_SERVICE }

/**
 * The vowen's npm registry token lives in its own keychain slot (a service
 * `npm/auth/run.mts` also writes to); the read is centralized here so every
 * keychain READ is test-safe and prompt-free under a test runner.
 */
const NPM_REGISTRY_KEYCHAIN = {
  account: 'registry-token',
  service: 'socket-vowen-npm-registry',
} as const

export async function readNpmRegistryToken(): Promise<string | undefined> {
  if (isUnderTest()) {
    return undefined
  }
  return await readSecret(NPM_REGISTRY_KEYCHAIN)
}

export interface CredentialSlot {
  readonly definitionId: string
  readonly envVar: string
}

function providerCredentialSlot(definitionId: string): CredentialSlot {
  const definition = credentialDefinition(definitionId)
  if (!definition?.environment) {
    throw new Error(
      'Provider credential definition is invalid. Where: credential catalog. Saw no environment mapping. Fix: declare an environment source for this provider credential.',
    )
  }
  return { definitionId, envVar: definition.environment.name }
}

export const CREDENTIAL_SLOTS = {
  anthropicApiKey: providerCredentialSlot('anthropic-api-key'),
  claudeOauthToken: providerCredentialSlot('claude-oauth-token'),
  fireworksAccountId: providerCredentialSlot('fireworks-account-id'),
  fireworksApiKey: providerCredentialSlot('fireworks-api-key'),
  githubCopilotToken: providerCredentialSlot('github-copilot-token'),
  opencodeGoApiKey: providerCredentialSlot('opencode-go-api-key'),
  opencodeZenApiKey: providerCredentialSlot('opencode-zen-api-key'),
  syntheticApiKey: providerCredentialSlot('synthetic-api-key'),
  typesafeApiKey: providerCredentialSlot('typesafe-api-key'),
} as const

export type CredentialName = keyof typeof CREDENTIAL_SLOTS

export function isUnderTest(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env['VITEST'] || env['VITEST_WORKER_ID'])
}

export async function readKeychainCredential(
  address: CredentialAddress,
): Promise<string | undefined> {
  if (isUnderTest()) {
    return undefined
  }
  return await readSecret(address)
}

export async function readCredential(
  name: CredentialName,
): Promise<string | undefined> {
  return await readCatalogCredential(CREDENTIAL_SLOTS[name].definitionId)
}

export function storeCredentialCommand(name: CredentialName): string {
  return `pnpm run setup:credentials -- ${CREDENTIAL_SLOTS[name].definitionId}`
}
