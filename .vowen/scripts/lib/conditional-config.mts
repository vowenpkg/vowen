import { githubReleaseEnabled } from '../release/github/config.mts'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === null || prototype === Object.prototype
}

export function hasCodeql(raw: Record<string, unknown>): boolean {
  const github = raw['github']
  return isPlainObject(github) && github['codeql'] === true
}

export function hasLocalAssistWorkflow(raw: Record<string, unknown>): boolean {
  const ai = raw['ai']
  return (
    isPlainObject(ai) &&
    ai['localAssist'] === true &&
    ai['localAssistWorkflow'] !== false
  )
}

export function markerCompilesRust(value: Record<string, unknown>): boolean {
  const build = value['build']
  if (
    typeof build === 'object' &&
    build !== null &&
    !Array.isArray(build) &&
    'type' in build &&
    build.type === 'rust'
  ) {
    return true
  }
  const capabilities = value['capabilities']
  if (
    typeof capabilities !== 'object' ||
    capabilities === null ||
    Array.isArray(capabilities)
  ) {
    return false
  }
  const cargoPaths = 'cargo' in capabilities ? capabilities.cargo : undefined
  return Array.isArray(cargoPaths) && cargoPaths.length > 0
}

// True when the vowen marker declares a non-empty
// docker.prebake.prebake list — the repo bakes + publishes prebake images, so
// it carries the prebake-publish workflow (CONDITIONAL_FILES configFlag).
export function hasNonEmptyPrebake(raw: Record<string, unknown>): boolean {
  const docker = raw['docker']
  if (!isPlainObject(docker)) {
    return false
  }
  const prebake = docker['prebake']
  if (!isPlainObject(prebake)) {
    return false
  }
  const list = prebake['prebake']
  return Array.isArray(list) && list.length > 0
}

// True when the vowen marker declares a non-empty `napi.platforms`
// list — the repo ships a native `.node` addon, so it carries the conditional
// publish-npm-addons.yml workflow (CONDITIONAL_FILES configFlag). Delivery has to
// be gated on the CONFIG rather than a job-level `if:` because GitHub parses a
// workflow against the repo's Actions allowlist before any `if:` runs: addon
// jobs in the vowen-wide publish-npm.yml kill that file at startup in every
// member whose allowlist omits the addon toolchain's actions.
export function hasNapiPlatforms(raw: Record<string, unknown>): boolean {
  const napi = raw['napi']
  if (!isPlainObject(napi)) {
    return false
  }
  const platforms = napi['platforms']
  return Array.isArray(platforms) && platforms.length > 0
}

// True when the vowen marker declares `build.from` as
// `github-action` — the repo ships itself at a git tag and the runner executes
// its COMMITTED dist/ bundle, so only it carries check-dist.yml
// (CONDITIONAL_FILES configFlag). `build.type` is too coarse a trigger here: a
// `js` member publishing to npm ships a tarball the registry builds from, and
// has no committed bundle for the gate to rebuild.
export function buildsAsGithubAction(raw: Record<string, unknown>): boolean {
  const build = raw['build']
  if (!isPlainObject(build)) {
    return false
  }
  return build['from'] === 'github-action'
}

// True when the member declares a GHCR publishing capability.
export function publishesToGhcr(raw: Record<string, unknown>): boolean {
  const ghcr = raw['ghcr']
  if (isPlainObject(ghcr)) {
    if (ghcr['enabled'] === false) {
      return false
    }
    if (ghcr['enabled'] === true) {
      return true
    }
  }
  return publishesRegistry(raw, 'ghcr')
}

/**
 * True when the repo bundles VENDORED dependencies, so it needs the vowen
 * rolldown plugin family (guarded define, engine-gate folding, factory
 * collision). Config data rather than a marker file: the family DELIVERS the
 * plugin the old marker pointed at, so a prune of that one copy made the whole
 * family undeliverable forever, and every build importing it broke.
 */
export function bundlesVendoredDeps(raw: Record<string, unknown>): boolean {
  const build = raw['build']
  return isPlainObject(build) && build['bundlesVendoredDeps'] === true
}

// A CONDITIONAL_FILES trigger that lives as config DATA in the
// vowen marker rather than as a marker file or a declared
// capability.
export function publishesCrates(raw: Record<string, unknown>): boolean {
  return publishesRegistry(raw, 'crates-registry')
}

export function publishesNpm(raw: Record<string, unknown>): boolean {
  const release = raw['release']
  if (isPlainObject(release)) {
    const packages = release['publishedPackages']
    if (Array.isArray(packages) && packages.length === 0) {
      return false
    }
  }
  return publishesRegistry(raw, 'npm-registry')
}

function publishesRegistry(
  raw: Record<string, unknown>,
  registry: string,
): boolean {
  const channels = [raw['build']]
  const secondaries = raw['secondaries']
  if (Array.isArray(secondaries)) {
    channels.push(...secondaries)
  }
  return channels.some(
    channel => isPlainObject(channel) && channel['from'] === registry,
  )
}

export type ConfigFlag =
  | 'bundlesVendoredDeps'
  | 'hasCodeql'
  | 'hasCratesRegistry'
  | 'hasGhcr'
  | 'hasGithubRelease'
  | 'hasLocalAssistWorkflow'
  | 'hasNapi'
  | 'hasNpmRegistry'
  | 'hasPrebake'
  | 'hasRust'
  | 'isGithubAction'

/**
 * True when the config-data trigger `flag` holds for the raw vowen
 * marker. THE authority for the CONDITIONAL_FILES `configFlag` triggers — the
 * check and its tests both route through this, so a new flag is one predicate
 * plus one arm, never a second derivation that can drift.
 */
export function configFlagHolds(
  flag: ConfigFlag,
  raw: Record<string, unknown>,
): boolean {
  switch (flag) {
    case 'bundlesVendoredDeps':
      return bundlesVendoredDeps(raw)
    case 'hasCodeql':
      return hasCodeql(raw)
    case 'hasGithubRelease':
      return githubReleaseEnabled(raw)
    case 'hasLocalAssistWorkflow':
      return hasLocalAssistWorkflow(raw)
    case 'hasCratesRegistry':
      return publishesCrates(raw)
    case 'hasNpmRegistry':
      return publishesNpm(raw)
    case 'hasGhcr':
      return publishesToGhcr(raw)
    case 'hasNapi':
      return hasNapiPlatforms(raw)
    case 'hasPrebake':
      return hasNonEmptyPrebake(raw)
    case 'hasRust':
      // Vowen-tier owns this predicate, so the sync's trigger and the pin
      // gate cannot disagree about which repos owe a toolchain pin.
      return markerCompilesRust(raw)
    case 'isGithubAction':
      return buildsAsGithubAction(raw)
    default:
      return false
  }
}
