import { isObject } from '@fleet/lib-stable/objects/predicates'
import { isNapiTarget } from '../util/napi-targets.mts'
import { isPackAppTriplet } from '../util/pack-app-triplets.mts'

export type ArtifactKind = 'exe' | 'node' | 'wasm' | 'bundle'
export const ARTIFACT_LANGUAGES = ['c', 'cpp', 'go', 'js', 'rs', 'ts'] as const
export type ArtifactLanguage = (typeof ARTIFACT_LANGUAGES)[number]

export interface ArtifactIdentity {
  name?: string | undefined
  language?: ArtifactLanguage | undefined
  kind: ArtifactKind
  platform?: string | undefined
}

export interface NpmArtifactReference {
  identity: ArtifactIdentity
  scope?: string | undefined
  subpath?: string | undefined
}

export interface CargoArtifactBinding {
  identity: ArtifactIdentity
  packageName: string
  crateName: string
}

function invalidArtifact(reason: string): never {
  throw new Error(`Invalid artifact identity: ${reason}`)
}

function isArtifactKind(value: string): value is ArtifactKind {
  return (
    value === 'bundle' ||
    value === 'exe' ||
    value === 'node' ||
    value === 'wasm'
  )
}

function isArtifactLanguage(value: string): value is ArtifactLanguage {
  return ARTIFACT_LANGUAGES.some(language => language === value)
}

export function validateArtifactIdentity(
  identity: unknown,
): asserts identity is ArtifactIdentity {
  if (
    !isObject(identity) ||
    typeof identity['kind'] !== 'string' ||
    !isArtifactKind(identity['kind'])
  ) {
    invalidArtifact('unknown artifact kind')
  }
  if (
    identity['name'] !== undefined &&
    (typeof identity['name'] !== 'string' ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(identity['name']))
  ) {
    invalidArtifact('logical name must be lowercase words joined by hyphens')
  }
  if (
    identity['language'] !== undefined &&
    (!identity['name'] ||
      typeof identity['language'] !== 'string' ||
      !isArtifactLanguage(identity['language']))
  ) {
    invalidArtifact(
      'language must be c, cpp, go, js, rs, or ts after a logical name',
    )
  }
  validateArtifactPlatform(identity['kind'], identity['platform'])
}

function validateArtifactPlatform(kind: ArtifactKind, platform: unknown): void {
  if (platform !== undefined) {
    if (kind === 'wasm') {
      invalidArtifact('wasm is platformless')
    }
    if (kind === 'node') {
      if (!isNapiTarget(platform)) {
        invalidArtifact('platform is not a napi-rs target')
      }
    } else if (!isPackAppTriplet(platform)) {
      invalidArtifact('platform is not a pack-app triplet')
    }
  }
}

function validateNpmArtifact(
  identity: ArtifactIdentity,
  scope: string | undefined,
): void {
  validateArtifactIdentity(identity)
  if (identity.kind === 'bundle') {
    invalidArtifact('a toolchain bundle is not an npm implementation package')
  }
  if (scope !== undefined && !/^[a-z0-9][a-z0-9._-]*$/.test(scope)) {
    invalidArtifact('scope must be an unprefixed npm scope')
  }
}

export function renderNpmArtifactName(
  identity: ArtifactIdentity,
  options: { scope?: string | undefined } = {},
): string {
  const scope = options.scope
  validateNpmArtifact(identity, scope)
  const stem = [
    identity.name,
    identity.language,
    identity.kind,
    identity.platform,
  ]
    .filter(part => part !== undefined)
    .join('.')
  return scope === undefined ? stem : `@${scope}/${stem}`
}

function parseArtifactStem(stem: string): ArtifactIdentity | undefined {
  const parts = stem.split('.')
  const kind = parts.findLast(isArtifactKind)
  if (kind === undefined) {
    if (parts.some(part => /^(?:bundle|exe|node|wasm)-/.test(part))) {
      invalidArtifact('semantic axes require dots before the platform triplet')
    }
    return undefined
  }
  const kindIndex = parts.lastIndexOf(kind)
  if (kindIndex > 2 || parts.length > kindIndex + 2) {
    invalidArtifact('unexpected semantic axes')
  }
  const language = kindIndex === 2 ? parts[1] : undefined
  if (language !== undefined && !isArtifactLanguage(language)) {
    invalidArtifact('unknown implementation language')
  }
  const identity: ArtifactIdentity = {
    name: kindIndex > 0 ? parts[0] : undefined,
    language,
    kind,
    platform: parts[kindIndex + 1],
  }
  return identity
}

export function parseNpmArtifactReference(
  value: string,
): NpmArtifactReference | undefined {
  const segments = value.split('/')
  const scoped = value.startsWith('@')
  const scope = scoped ? segments.shift()?.slice(1) : undefined
  const stem = segments.shift() ?? ''
  const identity = parseArtifactStem(stem)
  if (!identity) {
    return undefined
  }
  validateNpmArtifact(identity, scope)
  if (
    segments.some(
      segment =>
        !segment ||
        segment === '.' ||
        segment === '..' ||
        segment.includes('\\'),
    )
  ) {
    invalidArtifact('entry subpath must remain inside its package')
  }
  return {
    identity,
    scope,
    subpath: segments.length ? segments.join('/') : undefined,
  }
}

export function validateCargoArtifactBindings(
  bindings: readonly CargoArtifactBinding[],
): void {
  const families = new Map<string, string>()
  const packages = new Map<string, string>()
  const crates = new Map<string, string>()
  for (const binding of bindings) {
    const { identity, packageName, crateName } = binding
    validateArtifactIdentity(identity)
    if (!identity.name || identity.language !== 'rs') {
      invalidArtifact('Cargo bindings require a named Rust family')
    }
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(packageName)) {
      invalidArtifact('Cargo package names cannot contain dots')
    }
    if (!/^[a-z][a-z0-9_]*$/.test(crateName)) {
      invalidArtifact('Rust crate names require identifier characters')
    }
    const family = [identity.name, identity.language].join('.')
    const packageKey = packageName.replaceAll('_', '-')
    const selection = `${packageName}/${crateName}`
    if (
      (families.has(family) && families.get(family) !== selection) ||
      (packages.has(packageKey) && packages.get(packageKey) !== family) ||
      (crates.has(crateName) && crates.get(crateName) !== family)
    ) {
      invalidArtifact('Cargo family bindings collide')
    }
    families.set(family, selection)
    packages.set(packageKey, family)
    crates.set(crateName, family)
  }
}
