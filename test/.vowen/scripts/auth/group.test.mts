import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { credentialBindingId } from '../../../../.vowen/scripts/auth/identity.mts'
import type {
  CredentialBinding,
  CredentialBindingRecord,
  CredentialProfile,
  CredentialSubject,
} from '../../../../.vowen/scripts/auth/types.mts'
import { CREDENTIAL_PROFILE_SCHEMA_VERSION } from '../../../../.vowen/scripts/auth/types.mts'

const MOCK_KEY = Symbol.for('vowen.test.authGroupMocks')
const realProfileUrl = pathToFileURL(
  path.resolve('.vowen/scripts/auth/profile.mts'),
).href

interface GroupMockState {
  overrideSelect?: (
    profile: CredentialProfile,
    definitionId: string,
  ) => CredentialBindingRecord | undefined
}

const mockState: GroupMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:group-profile') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realProfile from ${JSON.stringify(realProfileUrl)}
          const state = globalThis[Symbol.for('vowen.test.authGroupMocks')]
          export function selectCredentialBinding(profile, definitionId) {
            if (state.overrideSelect) {
              return state.overrideSelect(profile, definitionId)
            }
            return realProfile.selectCredentialBinding(profile, definitionId)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/auth/group.mts') &&
      specifier === './profile.mts'
    ) {
      return { shortCircuit: true, url: 'mock:group-profile' }
    }
    return nextResolve(specifier, context)
  },
})

const { assertCredentialProfileIdentityGroups } =
  await import('../../../../.vowen/scripts/auth/group.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const LOCAL_PRINCIPAL = {
  id: 'uid:501',
  username: 'tester',
} as const

function makeBindingRecord(
  definitionId: string,
  overrides: Partial<Omit<CredentialBinding, 'subject'>> & {
    subject?: Partial<CredentialSubject>
  } = {},
): CredentialBindingRecord {
  const { subject: subjectOverrides, ...bindingOverrides } = overrides
  const binding: CredentialBinding = {
    definitionId,
    localPrincipal: LOCAL_PRINCIPAL,
    provider: 'fireworks',
    purpose: definitionId === 'fireworks-account-id' ? 'account-id' : 'api-key',
    realm: 'workspace-a',
    scope: 'personal',
    storage: 'fnox',
    subject: {
      account: 'acct-1',
      id: 'subj-1',
      kind: 'user',
      ...subjectOverrides,
    },
    ...bindingOverrides,
  }
  return {
    binding,
    bindingId: credentialBindingId(binding),
    state: 'stored',
  }
}

function makeProfile(
  records: readonly CredentialBindingRecord[],
  selections = records.map(record => ({
    bindingId: record.bindingId,
    definitionId: record.binding.definitionId,
  })),
): CredentialProfile {
  return {
    bindings: records,
    identities: [],
    localPrincipal: LOCAL_PRINCIPAL,
    revision: 1,
    schemaVersion: CREDENTIAL_PROFILE_SCHEMA_VERSION,
    selections,
  }
}

test('accepts profiles with matching identity groups and ignores non-grouped selections', () => {
  const anthropic = makeBindingRecord('anthropic-api-key', {
    provider: 'anthropic',
    purpose: 'api-key',
    realm: 'global',
  })
  const accountId = makeBindingRecord('fireworks-account-id')
  const apiKey = makeBindingRecord('fireworks-api-key')
  const profile = makeProfile([anthropic, accountId, apiKey])

  assert.doesNotThrow(() => assertCredentialProfileIdentityGroups(profile))
})

test('ignores selections whose definitionId is not in the catalog', () => {
  const unknown = makeBindingRecord('custom-unknown-definition', {
    provider: 'custom',
    purpose: 'api-key',
    realm: 'global',
  })
  const profile = makeProfile([unknown])

  assert.doesNotThrow(() => assertCredentialProfileIdentityGroups(profile))
})

test('throws when a grouped selection has no resolved binding record', t => {
  t.after(() => {
    mockState.overrideSelect = undefined
  })
  const accountId = makeBindingRecord('fireworks-account-id')
  const profile = makeProfile([accountId])
  mockState.overrideSelect = () => undefined

  assert.throws(
    () => assertCredentialProfileIdentityGroups(profile),
    /Credential identity group is incomplete\./,
  )
})

test('throws when bindings in the same identity group differ in any identity field', () => {
  const mismatchCases: Array<{
    name: string
    overrides: Partial<Omit<CredentialBinding, 'subject'>> & {
      subject?: Partial<CredentialSubject>
    }
  }> = [
    { name: 'provider', overrides: { provider: 'other-provider' } },
    { name: 'realm', overrides: { realm: 'workspace-b' } },
    { name: 'scope', overrides: { scope: 'vowen-security' } },
    { name: 'subject.account', overrides: { subject: { account: 'acct-2' } } },
    { name: 'subject.id', overrides: { subject: { id: 'subj-2' } } },
    {
      name: 'subject.kind',
      overrides: { subject: { kind: 'service-account' } },
    },
  ]

  for (const mismatch of mismatchCases) {
    const accountId = makeBindingRecord('fireworks-account-id')
    const apiKey = makeBindingRecord('fireworks-api-key', mismatch.overrides)
    const profile = makeProfile([accountId, apiKey])

    assert.throws(
      () => assertCredentialProfileIdentityGroups(profile),
      /Credential identity group is inconsistent\. Where: fireworks-account\./,
      `expected mismatch on ${mismatch.name} to throw`,
    )
  }
})
