import { validateArtifactIdentity } from './artifact.mts'
import type { ArtifactIdentity } from './artifact.mts'

function validateRegistryIdentity(identity: ArtifactIdentity): void {
  validateArtifactIdentity(identity)
  if (!identity.name) {
    throw new Error(
      'Invalid registry identity. Where: artifact name. Saw an unnamed artifact; wanted a logical name. Fix: supply the named artifact identity.',
    )
  }
}

function validatedRegistryRepository(repo: string): string {
  if (
    !/^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9_.-]+$/i.test(repo) ||
    repo.split('/').some(part => part === '.' || part === '..')
  ) {
    throw new Error(
      'Invalid artifact repository. Where: registry namespace. Saw an invalid name; wanted OWNER/REPO. Fix: supply the producer repository.',
    )
  }
  return repo.toLowerCase()
}

export function renderPublicArtifactRepository(
  repo: string,
  identity: ArtifactIdentity,
  options: { scope?: string | undefined } = {},
): string {
  validateRegistryIdentity(identity)
  const { scope } = options
  if (scope !== undefined && !/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(scope)) {
    throw new Error(
      'Invalid registry scope. Where: artifact namespace. Saw an invalid scope; wanted an unprefixed lowercase scope. Fix: supply the upstream package scope without @.',
    )
  }
  const name = [identity.name, identity.platform].filter(Boolean).join('-')
  return [validatedRegistryRepository(repo), scope, name]
    .filter(Boolean)
    .join('/')
}

export function renderPrivateArtifactRepository(
  repo: string,
  identity: ArtifactIdentity,
): string {
  validateRegistryIdentity(identity)
  return `${validatedRegistryRepository(repo)}/private-${identity.name}`
}

export function renderArtifactContentTag(
  identity: ArtifactIdentity,
  inputHash: string,
  options: { platformInRepository?: boolean | undefined } = {},
): string {
  validateRegistryIdentity(identity)
  if (!identity.platform || !/^[a-f0-9]{64}$/.test(inputHash)) {
    throw new Error(
      'Invalid artifact selector. Where: content tag. Saw a missing platform or invalid hash; wanted a canonical target and 64 lowercase hex digits. Fix: recompute the artifact identity.',
    )
  }
  return options.platformInRepository
    ? inputHash
    : `${inputHash}-${identity.platform}`
}
