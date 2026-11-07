import { assertCredentialProfileIdentityGroups } from './group.mts'
import { credentialDefinition } from './catalog.mts'
import { assertCredentialProfileOwner } from './identity.mts'
import { selectCatalogCredential } from './resolve.mts'
import type {
  CredentialBindingRecord,
  CredentialLocalPrincipal,
  CredentialProfile,
} from './types.mts'

export { assertCredentialProfileOwner } from './identity.mts'

export interface CredentialRequest {
  readonly environment: string
  readonly record: CredentialBindingRecord
}

export function credentialRequests(
  definitions: readonly string[],
  profile: CredentialProfile,
  principal: CredentialLocalPrincipal,
): readonly CredentialRequest[] {
  assertCredentialProfileOwner(profile, principal)
  assertCredentialProfileIdentityGroups(profile)
  const requests: CredentialRequest[] = []
  const names = new Set<string>()
  for (const definitionId of definitions) {
    const definition = credentialDefinition(definitionId)
    const record = selectCatalogCredential(definitionId, profile)
    if (!definition?.environment || !record) {
      throw new Error(
        `Credential selection is missing. Where: ${definitionId}. Saw no declared environment binding; wanted one selected credential. Fix: run setup:credentials for this definition.`,
      )
    }
    if (names.has(definition.environment.name)) {
      throw new Error(
        'Credential request is ambiguous. Where: environment mapping. Saw duplicate output names; wanted one binding per name. Fix: select each credential once.',
      )
    }
    names.add(definition.environment.name)
    requests.push({ environment: definition.environment.name, record })
  }
  return requests
}

export function credentialBrokerArguments(
  requests: readonly CredentialRequest[],
): string[] {
  const args: string[] = []
  for (const request of requests) {
    if (request.record.binding.storage !== 'sockeye') {
      throw new Error(
        `Credential storage cannot use this broker. Where: ${request.record.binding.definitionId}. Saw another storage adapter; wanted Sockeye. Fix: use its declared adapter or import through setup:credentials.`,
      )
    }
    args.push(
      '--credential',
      request.environment,
      '--binding',
      request.record.bindingId,
    )
  }
  return args
}
