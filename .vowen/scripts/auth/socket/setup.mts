import {
  assertCredentialProfileOwner,
  credentialBindingId,
  currentLocalPrincipal,
} from '../identity.mts'
import {
  activateCredentialProfile,
  createCredentialProfile,
  readCredentialProfile,
  selectCredentialBinding,
} from '../profile.mts'
import { credentialBindingLockPath } from '../../paths/auth.mts'
import { withCredentialMetadataLock } from '../profile/storage.mts'
import {
  validateCredentialOnePasswordSource,
  writeCredentialOnePasswordSource,
} from '../one-password.mts'
import type { CredentialBinding } from '../types.mts'
import type { CredentialWriteOptions } from '../resolve.mts'

export interface VowenSourceSetup {
  readonly account: string
  readonly realm: string
  readonly opAccount: string
  readonly opReference: string
}

export async function configureVowenTokenSource(
  config: VowenSourceSetup,
  options?:
    | (CredentialWriteOptions & {
        sourceWrite?: typeof writeCredentialOnePasswordSource | undefined
      })
    | undefined,
): Promise<string> {
  const opts = { __proto__: null, ...config }
  const dependencies = { __proto__: null, ...options }
  const principal = (dependencies.currentPrincipal ?? currentLocalPrincipal)()
  const profile =
    (await (dependencies.profile ?? readCredentialProfile)()) ??
    createCredentialProfile(principal)
  assertCredentialProfileOwner(profile, principal)
  const binding: CredentialBinding = {
    definitionId: 'socket-api-token',
    localPrincipal: principal,
    provider: 'socket',
    purpose: 'api-token',
    realm: opts.realm,
    scope: 'vowen-security',
    storage: 'managed-keychain',
    subject: { account: opts.account, kind: 'user' },
  }
  const bindingId = credentialBindingId(binding)
  const selected = selectCredentialBinding(profile, 'socket-api-token')
  if (selected && selected.bindingId !== bindingId) {
    throw new Error(
      'Vowen credential selection differs. Where: setup-all. Saw another selected identity or storage. Fix: explicitly reconcile the credential profile before configuring this source.',
    )
  }
  const match =
    // Explicit vault and item IDs each have 26 characters; the final segment selects one field.
    /^op:\/\/([a-z0-9]{26})\/([a-z0-9]{26})\/([a-z0-9_-]{1,128})$/iu.exec(
      opts.opReference,
    )
  const source = validateCredentialOnePasswordSource({
    account: opts.opAccount,
    bindingId,
    vault: match?.[1],
    item: match?.[2],
    field: match?.[3],
  })
  await (dependencies.lock ?? withCredentialMetadataLock)(
    credentialBindingLockPath(bindingId),
    async () => {
      if (!selected) {
        await (dependencies.activate ?? activateCredentialProfile)({
          expectedRevision: profile.revision,
          localPrincipal: principal,
          bindings: [
            ...profile.bindings,
            { binding, bindingId, state: 'selected' },
          ],
          identities: profile.identities,
          selections: [
            ...profile.selections,
            { definitionId: 'socket-api-token', bindingId },
          ],
        })
      }
      const current = await (dependencies.profile ?? readCredentialProfile)()
      if (
        !current ||
        selectCredentialBinding(current, 'socket-api-token')?.bindingId !==
          bindingId
      ) {
        throw new Error(
          'Vowen credential selection changed. Where: setup-all. Saw another binding during source setup. Fix: rerun setup for the selected identity.',
        )
      }
      assertCredentialProfileOwner(current, principal)
      await (dependencies.sourceWrite ?? writeCredentialOnePasswordSource)(
        source,
      )
    },
  )
  return bindingId
}
