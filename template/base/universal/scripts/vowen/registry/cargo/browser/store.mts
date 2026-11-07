import {
  assertCredentialProfileOwner,
  credentialBindingId,
  currentLocalPrincipal,
} from '../../../auth/identity.mts'
import {
  activateCredentialProfile,
  readCredentialProfile,
} from '../../../auth/profile.mts'
import {
  resolveCatalogCredential,
  selectCatalogCredential,
  writeManagedCatalogCredential,
} from '../../../auth/resolve.mts'
import type { CredentialBinding } from '../../../auth/types.mts'
import {
  clearCache,
  readSecret,
  writeSecret,
} from '../../../auth/keychain/store.mts'
import { buildCredentialAddress } from '../../../auth/binding.mts'
import { credentialBindingLockPath } from '../../../paths/auth.mts'
import { withCredentialMetadataLock } from '../../../auth/profile/storage.mts'
import { clearCredentialResolutionCache } from '../../../auth/resolve.mts'

export const CRATES_CREDENTIAL_DEFINITION = 'crates-api-token'
export const CRATES_CREDENTIAL_LIFETIME_MS = 8 * 60 * 60 * 1000

export interface CratesBrowserCredentialInput {
  token: string
  tokenId: number
  account: string
  crates: readonly string[]
  expiresAt: string
}

export interface CratesCredentialEnvelope extends CratesBrowserCredentialInput {
  schemaVersion: 1
  permissions: readonly ['trusted-publishing']
  createdAt: string
  revoked?: true | undefined
}

export function normalizeCratesCredentialNames(
  crates: readonly string[],
): string[] {
  if (
    !Array.isArray(crates) ||
    crates.length === 0 ||
    crates.some(
      crate =>
        typeof crate !== 'string' ||
        !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(crate),
    ) ||
    new Set(crates).size !== crates.length
  ) {
    throw Object.assign(
      new Error(
        'Crate intent is invalid. Where: browser credentials. Saw missing, duplicated, or invalid names; wanted exact declared crates. Fix: declare publishable crates before authentication.',
      ),
      { code: 'CRATES_INTENT_INVALID' },
    )
  }
  return crates.toSorted()
}

function validCratesCredentialIdentity(
  envelope: Partial<CratesCredentialEnvelope>,
): boolean {
  return (
    typeof envelope.token === 'string' &&
    /^cio[A-Za-z0-9_-]+$/.test(envelope.token) &&
    Number.isSafeInteger(envelope.tokenId) &&
    envelope.tokenId! > 0 &&
    typeof envelope.account === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(envelope.account)
  )
}

export function validateCratesCredentialEnvelope(
  value: unknown,
  now: number,
): CratesCredentialEnvelope {
  const envelope = value as Partial<CratesCredentialEnvelope> | null
  if (
    !envelope ||
    envelope.schemaVersion !== 1 ||
    !validCratesCredentialIdentity(envelope) ||
    !Array.isArray(envelope.permissions) ||
    envelope.permissions.length !== 1 ||
    envelope.permissions[0] !== 'trusted-publishing' ||
    typeof envelope.createdAt !== 'string' ||
    typeof envelope.expiresAt !== 'string' ||
    (envelope.revoked !== undefined && envelope.revoked !== true)
  ) {
    throw Object.assign(
      new Error(
        'Crates credential metadata is invalid. Where: managed credentials. Saw an invalid envelope; wanted scoped expiring credentials. Fix: authenticate again through the browser.',
      ),
      { code: 'CRATES_CREDENTIAL_INVALID' },
    )
  }
  const created = Date.parse(envelope.createdAt)
  const expiry = Date.parse(envelope.expiresAt)
  if (!validCratesCredentialLifetime(created, expiry, now)) {
    throw Object.assign(
      new Error(
        'Crates credential lifetime is invalid. Where: managed credentials. Saw invalid dates; wanted at most eight hours. Fix: authenticate again through the browser.',
      ),
      { code: 'CRATES_CREDENTIAL_INVALID' },
    )
  }
  normalizeCratesCredentialNames(envelope.crates ?? [])
  return envelope as CratesCredentialEnvelope
}

function validCratesCredentialLifetime(
  created: number,
  expiry: number,
  now: number,
): boolean {
  return (
    Number.isFinite(created) &&
    Number.isFinite(expiry) &&
    created <= now &&
    expiry > created &&
    expiry - created <= CRATES_CREDENTIAL_LIFETIME_MS
  )
}

function parseCratesCredentialEnvelope(
  raw: string,
  now: number,
): CratesCredentialEnvelope {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw Object.assign(
      new Error(
        'Crates credential metadata is unreadable. Where: managed credentials. Saw invalid JSON; wanted a scoped envelope. Fix: authenticate again through the browser.',
      ),
      { code: 'CRATES_CREDENTIAL_INVALID' },
    )
  }
  return validateCratesCredentialEnvelope(value, now)
}

export async function readCratesBrowserToken(
  options: {
    resolve?: typeof resolveCatalogCredential | undefined
    now?: (() => number) | undefined
  } = {},
): Promise<string | undefined> {
  const resolved = await (options.resolve ?? resolveCatalogCredential)(
    CRATES_CREDENTIAL_DEFINITION,
    { env: {} },
  )
  if (resolved.status !== 'resolved' || !resolved.value) {
    return undefined
  }
  const now = (options.now ?? Date.now)()
  const envelope = parseCratesCredentialEnvelope(resolved.value, now)
  if (resolved.binding?.subject.account !== envelope.account) {
    throw Object.assign(
      new Error(
        'Crates credential account differs. Where: selected binding. Saw mismatched identity metadata; wanted the selected account. Fix: authenticate as the selected crates account.',
      ),
      { code: 'CRATES_ACCOUNT_MISMATCH' },
    )
  }
  return !envelope.revoked && Date.parse(envelope.expiresAt) > now
    ? envelope.token
    : undefined
}

export interface CratesCredentialStoreDependencies {
  profile: typeof readCredentialProfile
  principal: typeof currentLocalPrincipal
  activate: typeof activateCredentialProfile
  write: typeof writeManagedCatalogCredential
}

export async function persistCratesBrowserCredential(
  envelope: CratesCredentialEnvelope,
  dependencies: CratesCredentialStoreDependencies = {
    profile: readCredentialProfile,
    principal: currentLocalPrincipal,
    activate: activateCredentialProfile,
    write: writeManagedCatalogCredential,
  },
): Promise<void> {
  const profile = await dependencies.profile()
  const principal = dependencies.principal()
  if (profile) {
    assertCredentialProfileOwner(profile, principal)
  }
  const selected =
    profile && selectCatalogCredential(CRATES_CREDENTIAL_DEFINITION, profile)
  if (
    selected &&
    (selected.binding.subject.account !== envelope.account ||
      selected.binding.storage !== 'managed-keychain')
  ) {
    throw Object.assign(
      new Error(
        'Crates account does not match the selected credential. Where: browser credential storage. Saw another provider identity; wanted the selected crates account. Fix: sign in as that account before retrying.',
      ),
      { code: 'CRATES_ACCOUNT_MISMATCH' },
    )
  }
  let expectedBindingId = selected?.bindingId
  if (!selected) {
    const binding: CredentialBinding = {
      definitionId: CRATES_CREDENTIAL_DEFINITION,
      localPrincipal: principal,
      provider: 'crates',
      purpose: 'api-token',
      realm: 'crates.io',
      scope: 'personal',
      storage: 'managed-keychain',
      subject: { account: envelope.account, kind: 'user' },
    }
    const bindingId = credentialBindingId(binding)
    expectedBindingId = bindingId
    const bindings = (profile?.bindings ?? []).filter(
      record => record.bindingId !== bindingId,
    )
    await dependencies.activate({
      expectedRevision: profile?.revision ?? 0,
      localPrincipal: principal,
      bindings: [...bindings, { binding, bindingId, state: 'selected' }],
      selections: [
        ...(profile?.selections ?? []),
        { bindingId, definitionId: CRATES_CREDENTIAL_DEFINITION },
      ],
    })
  }
  await dependencies.write(
    CRATES_CREDENTIAL_DEFINITION,
    JSON.stringify(envelope),
    {
      async profile() {
        const current = await dependencies.profile()
        const binding =
          current &&
          selectCatalogCredential(CRATES_CREDENTIAL_DEFINITION, current)
        if (
          binding?.bindingId !== expectedBindingId ||
          binding?.binding.subject.account !== envelope.account
        ) {
          throw Object.assign(
            new Error(
              'Crates credential selection changed. Where: Keychain write. Saw a different account; wanted the authenticated crates account. Fix: retry authentication for the selected account.',
            ),
            { code: 'CRATES_ACCOUNT_MISMATCH' },
          )
        }
        return current
      },
    },
  )
}

export interface CratesCredentialInvalidationDependencies {
  profile: typeof readCredentialProfile
  principal: typeof currentLocalPrincipal
  read: typeof readSecret
  write: typeof writeSecret
  lock: typeof withCredentialMetadataLock
  clear: () => void
}

export async function invalidateCratesBrowserCredential(
  input: Pick<CratesBrowserCredentialInput, 'tokenId' | 'crates' | 'account'>,
  dependencies: CratesCredentialInvalidationDependencies = {
    profile: readCredentialProfile,
    principal: currentLocalPrincipal,
    read: readSecret,
    write: writeSecret,
    lock: withCredentialMetadataLock,
    clear() {
      clearCredentialResolutionCache()
      clearCache()
    },
  },
): Promise<void> {
  const profile = await dependencies.profile()
  if (!profile) {
    return
  }
  assertCredentialProfileOwner(profile, dependencies.principal())
  const selected = selectCatalogCredential(
    CRATES_CREDENTIAL_DEFINITION,
    profile,
  )
  if (
    !selected ||
    selected.binding.storage !== 'managed-keychain' ||
    selected.binding.subject.account !== input.account
  ) {
    return
  }
  const crates = normalizeCratesCredentialNames(input.crates)
  await dependencies.lock(
    credentialBindingLockPath(selected.bindingId),
    async () => {
      const current = await dependencies.profile()
      if (
        !current ||
        selectCatalogCredential(CRATES_CREDENTIAL_DEFINITION, current)
          ?.bindingId !== selected.bindingId
      ) {
        return
      }
      const address = buildCredentialAddress(selected.binding)
      const raw = await dependencies.read(address)
      if (!raw) {
        return
      }
      const envelope = parseCratesCredentialEnvelope(raw, Date.now())
      if (
        envelope.tokenId !== input.tokenId ||
        envelope.account !== input.account ||
        JSON.stringify(normalizeCratesCredentialNames(envelope.crates)) !==
          JSON.stringify(crates)
      ) {
        return
      }
      await dependencies.write({
        ...address,
        value: JSON.stringify({ ...envelope, revoked: true }),
      })
      dependencies.clear()
    },
  )
}
