import { credentialDefinition } from './catalog.mts'
import { selectCredentialBinding } from './profile.mts'
import type { CredentialBindingRecord, CredentialProfile } from './types.mts'

export function assertCredentialProfileIdentityGroups(
  profile: CredentialProfile,
): void {
  const groups = new Map<string, CredentialBindingRecord>()
  for (const selection of profile.selections) {
    const definition = credentialDefinition(selection.definitionId)
    const identityGroup = definition?.identityGroup
    if (!identityGroup) {
      continue
    }
    const record = selectCredentialBinding(profile, selection.definitionId)
    if (!record) {
      throw new Error(
        'Credential identity group is incomplete. Where: credential selection. Saw a selected definition without its binding. Fix: select one stored binding for the definition.',
      )
    }
    const previous = groups.get(identityGroup)
    if (previous) {
      assertCredentialGroupIdentity(identityGroup, previous, record)
    } else {
      groups.set(identityGroup, record)
    }
  }
}

function assertCredentialGroupIdentity(
  identityGroup: string,
  left: CredentialBindingRecord,
  right: CredentialBindingRecord,
): void {
  const leftBinding = left.binding
  const rightBinding = right.binding
  if (
    leftBinding.provider !== rightBinding.provider ||
    leftBinding.realm !== rightBinding.realm ||
    leftBinding.scope !== rightBinding.scope ||
    leftBinding.subject.account !== rightBinding.subject.account ||
    leftBinding.subject.id !== rightBinding.subject.id ||
    leftBinding.subject.kind !== rightBinding.subject.kind
  ) {
    throw new Error(
      `Credential identity group is inconsistent. Where: ${identityGroup}. Saw bindings for different provider identities. Fix: select one scope, realm, and provider account for the complete credential group.`,
    )
  }
}
