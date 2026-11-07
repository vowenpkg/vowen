import { CI_SECRET_CREDENTIALS } from '../github/ci/catalog.mts'
import { GITHUB_APP_SLUGS } from '../github/apps.mts'

import type {
  CredentialScope,
  CredentialStorageKind,
  CredentialSubject,
  CredentialSubjectKind,
} from './types.mts'

export interface CredentialRealmPolicy {
  readonly kind: 'fixed' | 'required'
  readonly value?: string | undefined
}

export interface CredentialEnvironmentSource {
  readonly name: string
}

export interface CredentialOnePasswordDiscovery {
  readonly fieldLabels: readonly string[]
  readonly itemTitles?: readonly string[] | undefined
  readonly storage?: CredentialStorageKind | undefined
  readonly tags?: readonly string[] | undefined
  readonly vault?: string | undefined
}

export interface CredentialDefinition {
  readonly allowedScopes: readonly CredentialScope[]
  readonly allowedStorage: readonly CredentialStorageKind[]
  readonly definitionId: string
  readonly environment?: CredentialEnvironmentSource | undefined
  readonly identityGroup?: string | undefined
  readonly provider: string
  readonly purpose: string
  readonly onePassword?: CredentialOnePasswordDiscovery | undefined
  readonly realm: CredentialRealmPolicy
  readonly setupRealm?: string | undefined
  readonly setupScope?: CredentialScope | undefined
  readonly setupSubject?: CredentialSubject | undefined
  readonly subjectKinds: readonly CredentialSubjectKind[]
}

export const CLAUDE_KEYCHAIN_SERVICE = 'Claude Code-credentials'
export const CLAUDE_KEYCHAIN_ACCOUNT = 'claudeAiOauth'

const GITHUB_APP_IDENTITY_GROUPS: Readonly<Record<string, string>> = {
  KEEL_PR_APP_PRIVATE_KEY: 'github-pr-app',
  KEEL_PR_CLIENT_ID: 'github-pr-app',
  KEEL_RELEASE_APP_PRIVATE_KEY: 'github-release-app',
  KEEL_RELEASE_CLIENT_ID: 'github-release-app',
}

export const PROVIDER_CREDENTIAL_DEFINITIONS = [
  {
    allowedScopes: ['personal', 'keel-security'],
    allowedStorage: ['managed-keychain'],
    definitionId: 'crates-api-token',
    provider: 'crates',
    purpose: 'api-token',
    realm: { kind: 'fixed', value: 'crates.io' },
    subjectKinds: ['user', 'service-account'],
  },
  {
    allowedScopes: ['personal', 'keel-security'],
    allowedStorage: ['managed-keychain', 'sockeye'],
    definitionId: 'anthropic-api-key',
    environment: { name: 'ANTHROPIC_API_KEY' },
    provider: 'anthropic',
    purpose: 'api-key',
    realm: { kind: 'fixed', value: 'global' },
    subjectKinds: ['user', 'service-account'],
  },
  {
    allowedScopes: ['personal', 'keel-security'],
    allowedStorage: ['managed-keychain', 'sockeye'],
    definitionId: 'claude-oauth-token',
    environment: { name: 'CLAUDE_CODE_OAUTH_TOKEN' },
    provider: 'anthropic',
    purpose: 'oauth-token',
    realm: { kind: 'fixed', value: 'global' },
    subjectKinds: ['user'],
  },
  {
    allowedScopes: ['personal', 'keel-security'],
    allowedStorage: ['managed-keychain', 'sockeye'],
    definitionId: 'fireworks-account-id',
    identityGroup: 'fireworks-account',
    environment: { name: 'FIREWORKS_ACCOUNT_ID' },
    provider: 'fireworks',
    purpose: 'account-id',
    realm: { kind: 'required' },
    subjectKinds: ['user', 'service-account'],
  },
  {
    allowedScopes: ['personal', 'keel-security'],
    allowedStorage: ['managed-keychain', 'sockeye'],
    definitionId: 'fireworks-api-key',
    identityGroup: 'fireworks-account',
    environment: { name: 'FIREWORKS_API_KEY' },
    provider: 'fireworks',
    purpose: 'api-key',
    realm: { kind: 'required' },
    subjectKinds: ['user', 'service-account'],
  },
  {
    allowedScopes: ['personal', 'keel-security'],
    allowedStorage: ['managed-keychain', 'sockeye'],
    definitionId: 'github-copilot-token',
    environment: { name: 'GITHUB_COPILOT_TOKEN' },
    provider: 'github',
    purpose: 'copilot-token',
    realm: { kind: 'fixed', value: 'github.com' },
    subjectKinds: ['user'],
  },
  {
    allowedScopes: ['personal', 'keel-security'],
    allowedStorage: ['managed-keychain', 'sockeye'],
    definitionId: 'opencode-go-api-key',
    environment: { name: 'OPENCODE_GO_API_KEY' },
    provider: 'opencode',
    purpose: 'api-key',
    realm: { kind: 'fixed', value: 'opencode.ai/go' },
    subjectKinds: ['user', 'service-account'],
  },
  {
    allowedScopes: ['personal', 'keel-security'],
    allowedStorage: ['managed-keychain', 'sockeye'],
    definitionId: 'opencode-zen-api-key',
    environment: { name: 'OPENCODE_API_KEY' },
    provider: 'opencode',
    purpose: 'api-key',
    realm: { kind: 'fixed', value: 'opencode.ai/zen' },
    subjectKinds: ['user', 'service-account'],
  },
  {
    allowedScopes: ['personal', 'keel-security'],
    allowedStorage: ['managed-keychain', 'sockeye'],
    definitionId: 'synthetic-api-key',
    environment: { name: 'SYNTHETIC_API_KEY' },
    provider: 'synthetic',
    purpose: 'api-key',
    realm: { kind: 'fixed', value: 'global' },
    subjectKinds: ['user', 'service-account'],
  },
  {
    allowedScopes: ['personal', 'keel-security'],
    allowedStorage: ['managed-keychain', 'sockeye'],
    definitionId: 'typesafe-api-key',
    environment: { name: 'TYPESAFE_API_KEY' },
    provider: 'typesafe',
    purpose: 'api-key',
    realm: { kind: 'fixed', value: 'global' },
    subjectKinds: ['user', 'service-account'],
  },
] as const satisfies readonly CredentialDefinition[]

export const SLACK_CREDENTIAL_DEFINITION = {
  allowedScopes: ['personal', 'keel-security'],
  allowedStorage: ['managed-keychain', 'sockeye'],
  definitionId: 'slack-user-token',
  environment: { name: 'SLACK_USER_TOKEN' },
  provider: 'slack',
  purpose: 'user-token',
  realm: { kind: 'required' },
  subjectKinds: ['user'],
} as const satisfies CredentialDefinition

export const KEEL_API_TOKEN_CREDENTIAL_DEFINITION = {
  allowedScopes: ['personal', 'keel-security'],
  allowedStorage: ['managed-keychain', 'sockeye'],
  definitionId: 'keel-api-token',
  environment: { name: 'KEEL_API_TOKEN' },
  onePassword: {
    fieldLabels: ['token', 'credential', 'password'],
    itemTitles: ['api(socket): CLI and Firewall - API token'],
    storage: 'managed-keychain',
    tags: ['keel', 'socket', 'keel-api-token'],
    vault: 'Eng',
  },
  provider: 'socket',
  purpose: 'api-token',
  realm: { kind: 'required' },
  setupRealm: 'socket workspace',
  setupScope: 'keel-security',
  setupSubject: { account: 'KEEL_API_TOKEN', kind: 'user' },
  subjectKinds: ['user'],
} as const satisfies CredentialDefinition

function credentialPurposeFromName(name: string): string {
  return name.toLowerCase().replaceAll('_', '-')
}

export const CI_CREDENTIAL_DEFINITIONS = CI_SECRET_CREDENTIALS.map(
  credential => {
    const identityGroup = GITHUB_APP_IDENTITY_GROUPS[credential.name]
    const releaseAppCredential = identityGroup === 'github-release-app'
    const releaseAppPrivateKey =
      credential.name === 'KEEL_RELEASE_APP_PRIVATE_KEY'
    const setupSubject =
      identityGroup === 'github-pr-app'
        ? { account: GITHUB_APP_SLUGS.pr, kind: 'application' as const }
        : identityGroup === 'github-release-app'
          ? { account: GITHUB_APP_SLUGS.release, kind: 'application' as const }
          : undefined
    return {
      allowedScopes: ['keel-security'],
      allowedStorage: ['sockeye'],
      definitionId: `github-ci-${credentialPurposeFromName(credential.name)}`,
      environment: { name: credential.name },
      ...(identityGroup === undefined ? {} : { identityGroup }),
      ...(releaseAppCredential
        ? {
            onePassword: {
              fieldLabels: releaseAppPrivateKey
                ? ['private key', 'private_key', 'private-key']
                : ['client id', 'client_id', 'client-id'],
              storage: 'sockeye',
              tags: ['keel', 'github-app', 'publish'],
              vault: 'keel-security',
            },
          }
        : {}),
      provider: 'github',
      purpose: credentialPurposeFromName(credential.name),
      realm: { kind: 'fixed', value: 'github.com' },
      ...(setupSubject === undefined ? {} : { setupSubject }),
      subjectKinds:
        setupSubject === undefined
          ? ['application', 'service-account']
          : ['application'],
    } as const satisfies CredentialDefinition
  },
)

export const CREDENTIAL_DEFINITIONS = [
  ...PROVIDER_CREDENTIAL_DEFINITIONS,
  SLACK_CREDENTIAL_DEFINITION,
  KEEL_API_TOKEN_CREDENTIAL_DEFINITION,
  ...CI_CREDENTIAL_DEFINITIONS,
] as const satisfies readonly CredentialDefinition[]

export type CredentialDefinitionId =
  (typeof CREDENTIAL_DEFINITIONS)[number]['definitionId']

export function credentialDefinition(
  definitionId: string,
): CredentialDefinition | undefined {
  return CREDENTIAL_DEFINITIONS.find(
    definition => definition.definitionId === definitionId,
  )
}

export function credentialDefinitionsForProvider(
  provider: string,
): readonly CredentialDefinition[] {
  return CREDENTIAL_DEFINITIONS.filter(
    definition => definition.provider === provider,
  )
}

export function credentialDefinitionHasEnvironment(
  definition: CredentialDefinition,
): definition is CredentialDefinition & {
  readonly environment: CredentialEnvironmentSource
} {
  return definition.environment !== undefined
}
