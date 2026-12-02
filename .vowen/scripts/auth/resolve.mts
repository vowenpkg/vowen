import { clearCache, readSecret } from './keychain/store.mts'
import { safeProcessEnv } from '../process/safe-env.mts'
import { assertCredentialProfileIdentityGroups } from './group.mts'
import { persistManagedCredentialValue } from './managed-value.mts'
import { readFnoxCredential } from './fnox-store.mts'

import {
  credentialDefinition,
  credentialDefinitionHasEnvironment,
} from './catalog.mts'
import { buildCredentialAddress } from './binding.mts'
import {
  assertCredentialProfileOwner,
  credentialBindingId,
  credentialCacheKey,
  currentLocalPrincipal,
} from './identity.mts'
import {
  activateCredentialProfile,
  CredentialProfileConflictError,
  readCredentialProfile,
  selectCredentialBinding,
} from './profile.mts'
import { credentialBindingLockPath } from '../paths/auth.mts'
import { withCredentialMetadataLock } from './profile/storage.mts'
import { runCredentialKeychainAccess } from './keychain-access.mts'
import type { CredentialDefinition } from './catalog.mts'
import type {
  CredentialAddress,
  CredentialBinding,
  CredentialBindingRecord,
  CredentialLocalPrincipal,
  CredentialProfile,
} from './types.mts'

export type CredentialResolutionSource =
  | 'environment'
  | 'managed-keychain'
  | 'fnox'

export type CredentialUnavailableReason =
  | 'binding-unavailable'
  | 'keychain-attention-required'
  | 'credential-absent'
  | 'profile-unavailable'
  | 'fnox-credential-unavailable'

export interface CredentialResolution {
  readonly binding?: CredentialBinding | undefined
  readonly definition: CredentialDefinition
  readonly reason?: CredentialUnavailableReason | undefined
  readonly source?: CredentialResolutionSource | undefined
  readonly status: 'resolved' | 'unavailable'
  readonly value?: string | undefined
}

export interface CredentialResolveOptions {
  readonly mode?: 'background' | 'attended-retry' | undefined
  readonly clear?: (() => void) | undefined
  readonly currentPrincipal?: (() => CredentialLocalPrincipal) | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly profile?: (() => Promise<CredentialProfile | undefined>) | undefined
  readonly read?:
    | ((address: CredentialAddress) => Promise<string | undefined>)
    | undefined
}

export interface CredentialWriteOptions extends CredentialResolveOptions {
  readonly activateStored?: boolean | undefined
  readonly activate?: typeof activateCredentialProfile | undefined
  readonly lock?:
    | (<T>(filename: string, operation: () => Promise<T>) => Promise<T>)
    | undefined
  readonly write?:
    | ((address: CredentialAddress & { value: string }) => Promise<unknown>)
    | undefined
}

export interface CredentialCacheClearOptions {
  readonly binding?: CredentialBinding | undefined
}

const STORAGE_VERSION = 'credential-storage-v1'

const credentialReads = new Map<
  string,
  { readonly promise: Promise<string | undefined>; settled: boolean }
>()

export function selectCatalogCredential(
  definitionId: string,
  profile: CredentialProfile,
): CredentialBindingRecord | undefined {
  const definition = credentialDefinition(definitionId)
  if (!definition) {
    throw new Error(
      'Credential definition is unavailable. Where: credential catalog. Saw an unknown definition. Fix: select a declared credential definition.',
    )
  }
  const record = selectCredentialBinding(profile, definitionId)
  if (!record) {
    return undefined
  }
  assertCatalogBinding(definition, record.binding)
  return record
}

export async function resolveCatalogCredential(
  definitionId: string,
  options: CredentialResolveOptions = {},
): Promise<CredentialResolution> {
  const definition = credentialDefinition(definitionId)
  if (!definition) {
    throw new Error(
      'Credential definition is unavailable. Where: credential catalog. Saw an unknown definition. Fix: select a declared credential definition.',
    )
  }
  const profile = await (options.profile ?? readCredentialProfile)()
  if (!profile) {
    return unavailable(definition, 'profile-unavailable')
  }
  const principal = (options.currentPrincipal ?? currentLocalPrincipal)()
  assertCredentialProfileOwner(profile, principal)
  assertCredentialProfileIdentityGroups(profile)
  const selected = selectCatalogCredential(definitionId, profile)
  if (!selected) {
    return unavailable(definition, 'binding-unavailable')
  }
  const { binding } = selected
  const environment = credentialDefinitionHasEnvironment(definition)
    ? (options.env ?? safeProcessEnv())?.[definition.environment.name]
    : undefined
  if (environment) {
    return {
      binding,
      definition,
      source: 'environment',
      status: 'resolved',
      value: environment,
    }
  }
  const value = await readStoredCredential(binding, options)
  if (value === undefined) {
    return unavailable(
      definition,
      binding.storage === 'fnox'
        ? 'fnox-credential-unavailable'
        : 'keychain-attention-required',
      binding,
    )
  }
  return {
    binding,
    definition,
    source: binding.storage as CredentialResolutionSource,
    status: 'resolved',
    value,
  }
}

export async function readCatalogCredential(
  definitionId: string,
  options: CredentialResolveOptions = {},
): Promise<string | undefined> {
  const result = await resolveCatalogCredential(definitionId, options)
  return result.value
}

export async function selectedManagedCredentialAddress(
  definitionId: string,
  options: CredentialResolveOptions = {},
): Promise<CredentialAddress> {
  return (await selectedManagedCredential(definitionId, options)).address
}

interface ManagedCredentialSelection {
  readonly address: CredentialAddress
  readonly profile: CredentialProfile
  readonly record: CredentialBindingRecord
}

export interface ManagedCatalogCredential {
  readonly address: CredentialAddress
  readonly record: CredentialBindingRecord
}

export async function withManagedCatalogCredentials<T>(
  definitionIds: readonly string[],
  config: CredentialWriteOptions,
  operation: (credentials: readonly ManagedCatalogCredential[]) => Promise<T>,
): Promise<T> {
  assertManagedCredentialDefinitionIds(definitionIds)
  const safeOptions = { __proto__: null, ...config } as CredentialWriteOptions
  const initial = await managedCredentialSelections(definitionIds, safeOptions)
  const ids = initial.map(selection => selection.record.bindingId).toSorted()
  async function locked(index: number): Promise<T> {
    if (index === ids.length) {
      const selected = await managedCredentialSelections(
        definitionIds,
        safeOptions,
      )
      if (
        selected.some(
          (entry, position) =>
            entry.record.bindingId !== initial[position]!.record.bindingId,
        )
      ) {
        throw new Error(
          'Credential selection changed. Where: managed Keychain write. Saw another selected binding before storage write. Fix: rerun login for the currently selected provider account.',
        )
      }
      const result = await operation(selected)
      if (safeOptions.activateStored !== false) {
        await activateSelectedManagedCredentials(selected, safeOptions)
      }
      return result
    }
    return await (safeOptions.lock ?? withCredentialMetadataLock)(
      credentialBindingLockPath(ids[index]!),
      async () => await locked(index + 1),
    )
  }
  return await locked(0)
}

function assertManagedCredentialDefinitionIds(
  definitionIds: readonly string[],
): void {
  if (definitionIds.length === 0) {
    throw new Error(
      'Credential definitions are unavailable. Where: managed Keychain write. Saw no definitions. Fix: provide one or more unique catalog definition IDs.',
    )
  }
  if (new Set(definitionIds).size !== definitionIds.length) {
    throw new Error(
      'Credential definitions are invalid. Where: managed Keychain write. Saw duplicate definitions. Fix: provide each catalog definition ID once.',
    )
  }
}

async function managedCredentialSelections(
  definitionIds: readonly string[],
  config: CredentialResolveOptions,
): Promise<ManagedCredentialSelection[]> {
  const options = { __proto__: null, ...config } as CredentialResolveOptions
  const profile = await (options.profile ?? readCredentialProfile)()
  if (!profile) {
    throw new Error(
      'Credential binding is unavailable. Where: credential profile. Saw no profile. Fix: complete credential setup before storing this credential.',
    )
  }
  const principal = (options.currentPrincipal ?? currentLocalPrincipal)()
  assertCredentialProfileOwner(profile, principal)
  assertCredentialProfileIdentityGroups(profile)
  return definitionIds.map(definitionId =>
    selectedManagedCredentialFromProfile(definitionId, profile),
  )
}

async function activateSelectedManagedCredentials(
  selected: readonly ManagedCredentialSelection[],
  config: CredentialWriteOptions,
): Promise<void> {
  const options = { __proto__: null, ...config } as CredentialWriteOptions
  const profile = selected[0]!.profile
  if (!selected.some(entry => entry.record.state === 'selected')) {
    return
  }
  await (options.activate ?? activateCredentialProfile)({
    bindings: profile.bindings.map(record =>
      selected.some(entry => entry.record.bindingId === record.bindingId) &&
      record.state === 'selected'
        ? { ...record, state: 'stored' }
        : record,
    ),
    expectedRevision: profile.revision,
    identities: profile.identities,
    selections: profile.selections,
  })
}

async function selectedManagedCredential(
  definitionId: string,
  config: CredentialResolveOptions,
): Promise<ManagedCredentialSelection> {
  const options = { __proto__: null, ...config } as CredentialResolveOptions
  const definition = credentialDefinition(definitionId)
  if (!definition) {
    throw new Error(
      'Credential definition is unavailable. Where: credential catalog. Saw an unknown definition. Fix: select a declared credential definition.',
    )
  }
  const profile = await (options.profile ?? readCredentialProfile)()
  if (!profile) {
    throw new Error(
      'Credential binding is unavailable. Where: credential profile. Saw no profile. Fix: complete credential setup before storing this credential.',
    )
  }
  const principal = (options.currentPrincipal ?? currentLocalPrincipal)()
  assertCredentialProfileOwner(profile, principal)
  assertCredentialProfileIdentityGroups(profile)
  return selectedManagedCredentialFromProfile(definitionId, profile)
}

function selectedManagedCredentialFromProfile(
  definitionId: string,
  profile: CredentialProfile,
): ManagedCredentialSelection {
  const selected = selectCatalogCredential(definitionId, profile)
  if (!selected) {
    throw new Error(
      'Credential binding is unavailable. Where: credential selection. Saw no selected binding. Fix: select a binding during credential setup before storing this credential.',
    )
  }
  if (selected.binding.storage !== 'managed-keychain') {
    throw new Error(
      'Credential binding uses protected storage. Where: credential selection. Saw a non-managed Keychain binding. Fix: use pnpm run setup:credentials to store the selected credential.',
    )
  }
  return {
    address: buildCredentialAddress(selected.binding),
    profile,
    record: selected,
  }
}

export async function writeManagedCatalogCredential(
  definitionId: string,
  value: string,
  options: CredentialWriteOptions = {},
): Promise<void> {
  const safeOptions = {
    __proto__: null,
    ...options,
  } as CredentialWriteOptions
  const initial = await selectedManagedCredential(definitionId, safeOptions)
  await (safeOptions.lock ?? withCredentialMetadataLock)(
    credentialBindingLockPath(initial.record.bindingId),
    async () => {
      const selected = await selectedManagedCredential(
        definitionId,
        safeOptions,
      )
      if (selected.record.bindingId !== initial.record.bindingId) {
        throw new Error(
          'Credential selection changed. Where: managed Keychain write. Saw another selected binding before storage write. Fix: rerun login for the currently selected provider account.',
        )
      }
      clearCredentialResolutionCache()
      try {
        await persistManagedCredentialValue(
          selected.address,
          value,
          safeOptions,
        )
        if (selected.record.state !== 'selected') {
          return
        }
        await activateStoredManagedCredential(
          definitionId,
          selected,
          safeOptions,
        )
      } finally {
        clearCredentialResolutionCache()
      }
    },
  )
}

async function activateStoredManagedCredential(
  definitionId: string,
  initial: ManagedCredentialSelection,
  config: CredentialWriteOptions,
): Promise<void> {
  const options = { __proto__: null, ...config } as CredentialWriteOptions
  let selected = initial
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await (options.activate ?? activateCredentialProfile)({
        bindings: selected.profile.bindings.map(record =>
          record.bindingId === selected.record.bindingId
            ? { ...record, state: 'stored' }
            : record,
        ),
        expectedRevision: selected.profile.revision,
        identities: selected.profile.identities,
        selections: selected.profile.selections,
      })
      return
    } catch (error) {
      if (attempt !== 0 || !isCredentialProfileRevisionConflict(error)) {
        throw error
      }
      const refreshed = await selectedManagedCredential(definitionId, options)
      if (refreshed.record.bindingId !== initial.record.bindingId) {
        throw new Error(
          'Credential selection changed. Where: managed Keychain write. Saw another selected binding after storage write. Fix: rerun login for the currently selected provider account.',
        )
      }
      if (refreshed.record.state !== 'selected') {
        return
      }
      selected = refreshed
    }
  }
}

function isCredentialProfileRevisionConflict(error: unknown): boolean {
  return error instanceof CredentialProfileConflictError
}

export function clearCredentialResolutionCache(
  options: CredentialCacheClearOptions = {},
): void {
  const { binding } = options
  if (binding) {
    credentialReads.delete(credentialCacheKey(binding, STORAGE_VERSION))
    return
  }
  credentialReads.clear()
}

function assertCatalogBinding(
  definition: CredentialDefinition,
  binding: CredentialBinding,
): void {
  if (
    binding.definitionId !== definition.definitionId ||
    binding.provider !== definition.provider ||
    binding.purpose !== definition.purpose ||
    !definition.allowedScopes.includes(binding.scope) ||
    !definition.allowedStorage.includes(binding.storage) ||
    !definition.subjectKinds.includes(binding.subject.kind)
  ) {
    throw new Error(
      'Credential binding does not match its definition. Where: credential selection. Saw a mismatched scope, provider, subject, purpose, or storage. Fix: select a catalog-valid binding.',
    )
  }
  if (
    (definition.realm.kind === 'fixed' &&
      binding.realm !== definition.realm.value) ||
    (definition.realm.kind === 'required' && binding.realm === 'global')
  ) {
    throw new Error(
      'Credential binding realm is invalid. Where: credential selection. Saw a realm outside the credential definition. Fix: select the provider tenant or workspace explicitly.',
    )
  }
}

async function readStoredCredential(
  binding: CredentialBinding,
  config: CredentialResolveOptions,
): Promise<string | undefined> {
  const options = { __proto__: null, ...config } as CredentialResolveOptions
  if (binding.storage === 'fnox') {
    return readFnoxCredential(credentialBindingId(binding))
  }
  if (binding.storage !== 'managed-keychain') {
    throw new Error(
      'Credential storage is unavailable. Where: credential resolution. Saw an undeclared storage adapter. Fix: select a catalog-declared storage adapter.',
    )
  }
  const key = credentialCacheKey(binding, STORAGE_VERSION)
  const existing = credentialReads.get(key)
  if (existing && (options.mode !== 'attended-retry' || !existing.settled)) {
    return await existing.promise
  }
  if (options.mode !== 'attended-retry') {
    return undefined
  }
  const read = options.read ?? readSecret
  const entry: {
    promise: Promise<string | undefined>
    settled: boolean
  } = { promise: Promise.resolve(undefined), settled: false }
  const operation = runCredentialKeychainAccess({
    bindingId: credentialBindingId(binding),
    mode: 'attended-retry',
    operation: async () => {
      try {
        ;(options.clear ?? clearCache)()
        const value = await read(buildCredentialAddress(binding))
        if (value === undefined) {
          throw new Error('Credential read did not return a value.')
        }
        return { __proto__: null, outcome: 'ready' as const, value }
      } catch {
        return {
          __proto__: null,
          outcome: 'attention-required' as const,
          reason: 'uncertain-failure' as const,
        }
      }
    },
  })
  const pending = operation.then(
    access => {
      if (credentialReads.get(key) !== entry) {
        return undefined
      }
      if (access.outcome !== 'ready') {
        credentialReads.delete(key)
        return undefined
      }
      entry.settled = true
      return access.value
    },
    error => {
      if (credentialReads.get(key) === entry) {
        credentialReads.delete(key)
      }
      throw error
    },
  )
  entry.promise = pending
  credentialReads.set(key, entry)
  const value = await entry.promise
  if (value === undefined && credentialReads.get(key) === entry) {
    credentialReads.delete(key)
  }
  return value
}

function unavailable(
  definition: CredentialDefinition,
  reason: CredentialUnavailableReason,
  binding?: CredentialBinding | undefined,
): CredentialResolution {
  return {
    ...(binding ? { binding } : {}),
    definition,
    reason,
    status: 'unavailable',
  }
}
