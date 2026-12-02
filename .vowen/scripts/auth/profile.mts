import path from 'node:path'

import {
  assertCredentialCatalogKey,
  assertCredentialSegment,
} from './identity.mts'
import { credentialProfilePath } from '../paths/auth.mts'
import {
  parseCredentialProfile,
  validateCredentialProfile,
} from './profile/schema.mts'
import {
  readCredentialMetadata,
  withCredentialMetadataLock,
  writeCredentialMetadataUnlocked,
} from './profile/storage.mts'
import { CREDENTIAL_PROFILE_SCHEMA_VERSION } from './types.mts'
import type {
  CredentialBindingRecord,
  CredentialLocalPrincipal,
  CredentialProfile,
  CredentialProfileActivation,
  CredentialProfileReadOptions,
  CredentialProfileWriteConfig,
} from './types.mts'

export { validateCredentialProfile } from './profile/schema.mts'
export {
  readCredentialMetadata,
  withCredentialMetadataLock,
  writeCredentialMetadata,
} from './profile/storage.mts'

export class CredentialProfileConflictError extends Error {
  readonly code = 'CREDENTIAL_PROFILE_CONFLICT'

  constructor(operation: 'activation' | 'write') {
    super(
      `Credential profile changed. Where: credential ${operation}. Saw a stale profile revision. Fix: reread the profile and retry the transaction.`,
    )
    this.name = 'CredentialProfileConflictError'
  }
}

export async function activateCredentialProfile(
  activation: CredentialProfileActivation,
  options: CredentialProfileReadOptions = {},
): Promise<CredentialProfile> {
  return await withCredentialProfileLock(options, async () => {
    const current = await readCredentialProfileUnlocked(options)
    const currentRevision = current?.revision ?? 0
    if (currentRevision !== activation.expectedRevision) {
      throw new CredentialProfileConflictError('activation')
    }
    if (!current && !activation.localPrincipal) {
      throw new Error(
        'Credential profile is missing. Where: credential activation. Saw no profile owner. Fix: provide the current local principal during initial setup.',
      )
    }
    const next: CredentialProfile = {
      bindings: activation.bindings ?? current?.bindings ?? [],
      identities: activation.identities ?? current?.identities ?? [],
      localPrincipal: current?.localPrincipal ?? activation.localPrincipal!,
      revision: currentRevision + 1,
      schemaVersion: CREDENTIAL_PROFILE_SCHEMA_VERSION,
      selections: activation.selections,
    }
    validateCredentialProfile(next)
    await writeCredentialMetadataUnlocked(profilePathFor(options), next, {
      stateRoot: profileRootFor(options),
    })
    return next
  })
}

export function createCredentialProfile(
  localPrincipal: CredentialLocalPrincipal,
): CredentialProfile {
  assertCredentialSegment(localPrincipal.id, 'local principal ID')
  assertCredentialSegment(localPrincipal.username, 'local principal username')
  return {
    bindings: [],
    identities: [],
    localPrincipal,
    revision: 0,
    schemaVersion: CREDENTIAL_PROFILE_SCHEMA_VERSION,
    selections: [],
  }
}

export async function readCredentialProfile(
  options: CredentialProfileReadOptions = {},
): Promise<CredentialProfile | undefined> {
  return await readCredentialProfileUnlocked(options)
}

export function selectCredentialBinding(
  profile: CredentialProfile,
  definitionId: string,
): CredentialBindingRecord | undefined {
  validateCredentialProfile(profile)
  assertCredentialCatalogKey(definitionId, 'definition ID')
  const selection = profile.selections.find(
    candidate => candidate.definitionId === definitionId,
  )
  return selection
    ? profile.bindings.find(
        candidate => candidate.bindingId === selection.bindingId,
      )
    : undefined
}

export async function withCredentialProfileLock<T>(
  config: CredentialProfileReadOptions,
  operation: () => Promise<T>,
): Promise<T> {
  const profilePath = profilePathFor(config)
  return await withCredentialMetadataLock(profilePath, operation, {
    stateRoot: profileRootFor(config),
  })
}

export async function writeCredentialProfile(
  profile: CredentialProfile,
  config: CredentialProfileWriteConfig,
): Promise<void> {
  const safeConfig = { __proto__: null, ...config } as typeof config
  await withCredentialProfileLock(config, async () => {
    const current = await readCredentialProfileUnlocked(config)
    const currentRevision = current?.revision ?? 0
    if (currentRevision !== safeConfig.expectedRevision) {
      throw new CredentialProfileConflictError('write')
    }
    const persistedProfile = current
      ? profile
      : { ...profile, revision: safeConfig.expectedRevision + 1 }
    if (persistedProfile.revision !== safeConfig.expectedRevision + 1) {
      throw new Error(
        'Credential profile revision is invalid. Where: credential profile write. Saw a revision that cannot follow the current profile. Fix: rebuild the profile from its current revision.',
      )
    }
    validateCredentialProfile(persistedProfile)
    await writeCredentialMetadataUnlocked(
      profilePathFor(config),
      persistedProfile,
      { stateRoot: profileRootFor(config) },
    )
  })
}

async function readCredentialProfileUnlocked(
  config: CredentialProfileReadOptions,
): Promise<CredentialProfile | undefined> {
  const value = await readCredentialMetadata(profilePathFor(config), {
    stateRoot: profileRootFor(config),
  })
  return value === undefined ? undefined : parseCredentialProfile(value)
}

function profilePathFor(config: CredentialProfileReadOptions): string {
  const safeConfig = { __proto__: null, ...config } as typeof config
  return safeConfig.profilePath ?? credentialProfilePath()
}

function profileRootFor(config: CredentialProfileReadOptions): string {
  return path.dirname(profilePathFor(config))
}
