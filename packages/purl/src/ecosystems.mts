/**
 * @file Ecosystem-specific PURL normalization and validation rules.
 */

import { PURL_TYPE, PurlError } from './types.mts'
import type { ParsedPurlComponents } from './types.mts'

const TYPE_RE = /^[a-z][a-z0-9.+-]*$/u

const LOWERCASE_NAME_TYPES = new Set<string>([
  PURL_TYPE.ALPM,
  PURL_TYPE.APK,
  PURL_TYPE.BITBUCKET,
  PURL_TYPE.COMPOSER,
  PURL_TYPE.DEB,
  PURL_TYPE.DOCKER,
  PURL_TYPE.GITHUB,
  PURL_TYPE.HEX,
  PURL_TYPE.MLFLOW,
  PURL_TYPE.OCI,
  PURL_TYPE.PUB,
  PURL_TYPE.PYPI,
  PURL_TYPE.RPM,
])

const LOWERCASE_NAMESPACE_TYPES = new Set<string>([
  PURL_TYPE.ALPM,
  PURL_TYPE.APK,
  PURL_TYPE.BITBUCKET,
  PURL_TYPE.COMPOSER,
  PURL_TYPE.DEB,
  PURL_TYPE.GITHUB,
  PURL_TYPE.GOLANG,
  PURL_TYPE.HEX,
  PURL_TYPE.NPM,
  PURL_TYPE.RPM,
])

const REQUIRE_NAMESPACE_TYPES = new Set<string>([
  PURL_TYPE.BITBUCKET,
  PURL_TYPE.COMPOSER,
  PURL_TYPE.GITHUB,
  PURL_TYPE.MAVEN,
  PURL_TYPE.SWIFT,
])

const FORBID_NAMESPACE_TYPES = new Set<string>([
  PURL_TYPE.CARGO,
  PURL_TYPE.COCOAPODS,
  PURL_TYPE.CONDA,
  PURL_TYPE.CRAN,
  PURL_TYPE.GEM,
  PURL_TYPE.HACKAGE,
  PURL_TYPE.NUGET,
  PURL_TYPE.OCI,
  PURL_TYPE.PUB,
  PURL_TYPE.PYPI,
])

export function normalizeType(rawType: string): string {
  const lowered = rawType.trim().toLowerCase()
  if (!lowered || !TYPE_RE.test(lowered)) {
    throw new PurlError(
      `purl type "${rawType}" must start with an ascii letter and match [a-z0-9.+-]`,
    )
  }
  return lowered
}

function normalizePypiName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/gu, '-')
}

function normalizeNpmComponents(
  namespace: string | undefined,
  name: string,
): { namespace: string | undefined; name: string } {
  let ns = namespace
  let pkg = name
  if (ns !== undefined) {
    if (!ns.startsWith('@')) {
      throw new PurlError(`npm purl namespace "${ns}" must start with "@"`)
    }
    ns = ns.toLowerCase()
  }
  // Preserve legacy mixed-case npm names only when explicitly passed; new names are lowercase.
  if (pkg.includes('/') || pkg.includes(' ')) {
    throw new PurlError(`npm purl name "${pkg}" contains invalid characters`)
  }
  if (ns !== undefined && pkg !== pkg.toLowerCase()) {
    pkg = pkg.toLowerCase()
  }
  return { namespace: ns, name: pkg }
}

function normalizeEcosystemName(
  type: string,
  namespace: string | undefined,
  name: string,
): { namespace: string | undefined; name: string } {
  if (type === PURL_TYPE.PYPI) {
    return { namespace, name: normalizePypiName(name) }
  }
  if (type === PURL_TYPE.NPM) {
    return normalizeNpmComponents(namespace, name)
  }
  if (type === PURL_TYPE.GOLANG) {
    return { namespace: namespace?.toLowerCase(), name: name.toLowerCase() }
  }
  return {
    namespace,
    name: LOWERCASE_NAME_TYPES.has(type) ? name.toLowerCase() : name,
  }
}

export function normalizeByEcosystem(
  components: ParsedPurlComponents,
): ParsedPurlComponents {
  const type = normalizeType(components.type)
  let namespace = components.namespace
    ?.split('/')
    .filter(seg => seg.length > 0)
    .join('/')
  if (!namespace) {
    namespace = undefined
  }
  if (!components.name || components.name.trim().length === 0) {
    throw new PurlError('purl name is required and must not be empty')
  }
  if (REQUIRE_NAMESPACE_TYPES.has(type) && namespace === undefined) {
    throw new PurlError(`purl type "${type}" requires a namespace`)
  }
  if (FORBID_NAMESPACE_TYPES.has(type) && namespace !== undefined) {
    throw new PurlError(`purl type "${type}" must not specify a namespace`)
  }
  if (namespace !== undefined && LOWERCASE_NAMESPACE_TYPES.has(type)) {
    namespace = namespace.toLowerCase()
  }

  const normalized = normalizeEcosystemName(type, namespace, components.name)
  if (type === PURL_TYPE.PUB && !/^[a-z0-9_]+$/u.test(normalized.name)) {
    throw new PurlError(
      `pub purl name "${normalized.name}" must match [a-z0-9_]`,
    )
  }

  return {
    type,
    namespace: normalized.namespace,
    name: normalized.name,
    version: components.version,
    qualifiers: components.qualifiers,
    subpath: components.subpath,
  }
}
