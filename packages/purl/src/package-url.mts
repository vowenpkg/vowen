/**
 * @file Core `PackageURL` class, `PurlBuilder`, parser, stringifier, and
 *   comparison/matching utilities implementing the Package URL specification.
 */

import { normalizeByEcosystem } from './ecosystems.mts'
import {
  assertNoInjection,
  decodePurlComponent,
  encodeName,
  encodeNamespace,
  encodeQualifierValue,
  encodeSubpath,
  encodeVersion,
  normalizeQualifiers,
  normalizeSubpath,
} from './encode.mts'
import { err, ok, PURL_TYPE, PurlError } from './types.mts'
import type {
  PackageURLObject,
  ParsedPurlComponents,
  PurlResult,
  QualifiersInput,
  QualifiersObject,
} from './types.mts'

function parseQualifiersString(
  rawQualifiers: string | undefined,
): QualifiersObject | undefined {
  if (!rawQualifiers) {
    return undefined
  }
  const pairs: QualifiersObject = Object.create(null) as QualifiersObject
  for (const part of rawQualifiers.split('&')) {
    if (!part) {
      continue
    }
    const eqIdx = part.indexOf('=')
    if (eqIdx === -1) {
      throw new PurlError(`purl qualifier "${part}" is missing "="`)
    }
    pairs[part.slice(0, eqIdx)] = decodePurlComponent(
      part.slice(eqIdx + 1),
      'qualifier value',
    )
  }
  return normalizeQualifiers(pairs)
}

function splitNamespaceAndName(body: string): {
  namespace: string | undefined
  name: string
} {
  const lastSlash = body.lastIndexOf('/')
  if (lastSlash === -1) {
    return { namespace: undefined, name: decodePurlComponent(body, 'name') }
  }
  const namespace = body
    .slice(0, lastSlash)
    .split('/')
    .filter(Boolean)
    .map(seg => decodePurlComponent(seg, 'namespace'))
    .join('/')
  return {
    namespace,
    name: decodePurlComponent(body.slice(lastSlash + 1), 'name'),
  }
}

export function parsePurlString(raw: string): ParsedPurlComponents {
  if (typeof raw !== 'string') {
    throw new PurlError('purl input must be a string')
  }
  assertNoInjection(raw, 'string')
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    throw new PurlError('purl string must not be empty')
  }

  const hashIdx = trimmed.indexOf('#')
  const rawSubpath = hashIdx === -1 ? undefined : trimmed.slice(hashIdx + 1)
  const beforeHash = hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx)

  const queryIdx = beforeHash.indexOf('?')
  const rawQualifiers =
    queryIdx === -1 ? undefined : beforeHash.slice(queryIdx + 1)
  let remainder = queryIdx === -1 ? beforeHash : beforeHash.slice(0, queryIdx)

  const colonIdx = remainder.indexOf(':')
  if (colonIdx === -1) {
    throw new PurlError('purl must start with the "pkg:" scheme')
  }
  const scheme = remainder.slice(0, colonIdx).toLowerCase()
  if (scheme !== 'pkg') {
    throw new PurlError(`purl scheme must be "pkg", saw "${scheme}"`)
  }
  remainder = remainder.slice(colonIdx + 1).replace(/^\/+/u, '')

  const firstSlash = remainder.indexOf('/')
  if (firstSlash === -1) {
    throw new PurlError('purl must contain a type and name separated by "/"')
  }
  const rawType = remainder.slice(0, firstSlash)
  remainder = remainder.slice(firstSlash + 1).replace(/^\/+|\/+$/gu, '')
  if (!remainder) {
    throw new PurlError('purl name is required')
  }

  const atIdx = remainder.indexOf('@', remainder.lastIndexOf('/') + 1)
  const rawVersion = atIdx === -1 ? undefined : remainder.slice(atIdx + 1)
  const namePart = atIdx === -1 ? remainder : remainder.slice(0, atIdx)
  const { namespace, name } = splitNamespaceAndName(namePart)
  const version = rawVersion
    ? decodePurlComponent(rawVersion, 'version')
    : undefined
  const qualifiers = parseQualifiersString(rawQualifiers)
  const subpath = rawSubpath
    ? normalizeSubpath(
        rawSubpath
          .split('/')
          .map(seg => decodePurlComponent(seg, 'subpath'))
          .join('/'),
      )
    : undefined

  return normalizeByEcosystem({
    type: rawType,
    namespace,
    name,
    version,
    qualifiers,
    subpath,
  })
}

export function stringifyPurl(purl: PackageURLObject): string {
  let out = `pkg:${purl.type}/`
  if (purl.namespace) {
    out += `${encodeNamespace(purl.namespace)}/`
  }
  out += encodeName(purl.name)
  if (purl.version !== undefined && purl.version !== '') {
    out += `@${encodeVersion(purl.version)}`
  }
  if (purl.qualifiers) {
    const keys = Object.keys(purl.qualifiers).toSorted()
    const pairs: string[] = []
    for (const k of keys) {
      const v = purl.qualifiers[k]
      if (v !== undefined && v !== '') {
        pairs.push(`${k}=${encodeQualifierValue(v)}`)
      }
    }
    if (pairs.length > 0) {
      out += `?${pairs.join('&')}`
    }
  }
  if (purl.subpath) {
    out += `#${encodeSubpath(purl.subpath)}`
  }
  return out
}

export class PackageURL implements ParsedPurlComponents {
  readonly type: string
  readonly namespace: string | undefined
  readonly name: string
  readonly version: string | undefined
  readonly qualifiers: QualifiersObject | undefined
  readonly subpath: string | undefined

  constructor(
    type: string,
    namespace?: string | undefined,
    name = '',
    version?: string | undefined,
    qualifiers?: QualifiersInput,
    subpath?: string | undefined,
  ) {
    assertNoInjection(type, 'type')
    if (namespace !== undefined) {
      assertNoInjection(namespace, 'namespace')
    }
    assertNoInjection(name, 'name')
    if (version !== undefined) {
      assertNoInjection(version, 'version')
    }
    const normalized = normalizeByEcosystem({
      type,
      namespace: namespace || undefined,
      name,
      version: version || undefined,
      qualifiers: normalizeQualifiers(qualifiers),
      subpath: normalizeSubpath(subpath),
    })
    this.type = normalized.type
    this.namespace = normalized.namespace
    this.name = normalized.name
    this.version = normalized.version
    this.qualifiers = normalized.qualifiers
    this.subpath = normalized.subpath
    Object.freeze(this)
  }

  static fromString(purlString: string): PackageURL {
    const parsed = parsePurlString(purlString)
    return new PackageURL(
      parsed.type,
      parsed.namespace,
      parsed.name,
      parsed.version,
      parsed.qualifiers,
      parsed.subpath,
    )
  }

  static tryFromString(purlString: string): PurlResult<PackageURL> {
    try {
      return ok(PackageURL.fromString(purlString))
    } catch (error) {
      return err(
        error instanceof PurlError
          ? error
          : new PurlError(String(error), 'PURL_INVALID'),
      )
    }
  }

  static fromObject(obj: PackageURLObject): PackageURL {
    return new PackageURL(
      obj.type,
      obj.namespace,
      obj.name,
      obj.version,
      obj.qualifiers,
      obj.subpath,
    )
  }

  static fromNpm(
    name: string,
    version?: string,
    qualifiers?: QualifiersInput,
    subpath?: string,
  ): PackageURL {
    if (name.startsWith('@') && name.includes('/')) {
      const slash = name.indexOf('/')
      return new PackageURL(
        PURL_TYPE.NPM,
        name.slice(0, slash),
        name.slice(slash + 1),
        version,
        qualifiers,
        subpath,
      )
    }
    return new PackageURL(
      PURL_TYPE.NPM,
      undefined,
      name,
      version,
      qualifiers,
      subpath,
    )
  }

  static fromCargo(name: string, version?: string): PackageURL {
    return new PackageURL(PURL_TYPE.CARGO, undefined, name, version)
  }

  static fromPypi(name: string, version?: string): PackageURL {
    return new PackageURL(PURL_TYPE.PYPI, undefined, name, version)
  }

  static fromGolang(
    modulePath: string,
    version?: string,
    subpath?: string,
  ): PackageURL {
    const slash = modulePath.lastIndexOf('/')
    if (slash === -1) {
      return new PackageURL(
        PURL_TYPE.GOLANG,
        undefined,
        modulePath,
        version,
        undefined,
        subpath,
      )
    }
    return new PackageURL(
      PURL_TYPE.GOLANG,
      modulePath.slice(0, slash),
      modulePath.slice(slash + 1),
      version,
      undefined,
      subpath,
    )
  }

  static fromMaven(
    groupId: string,
    artifactId: string,
    version?: string,
    qualifiers?: QualifiersInput,
  ): PackageURL {
    return new PackageURL(
      PURL_TYPE.MAVEN,
      groupId,
      artifactId,
      version,
      qualifiers,
    )
  }

  static fromNuget(name: string, version?: string): PackageURL {
    return new PackageURL(PURL_TYPE.NUGET, undefined, name, version)
  }

  static fromGem(name: string, version?: string): PackageURL {
    return new PackageURL(PURL_TYPE.GEM, undefined, name, version)
  }

  static fromComposer(
    vendor: string,
    name: string,
    version?: string,
  ): PackageURL {
    return new PackageURL(PURL_TYPE.COMPOSER, vendor, name, version)
  }

  static fromGithub(
    owner: string,
    repo: string,
    version?: string,
    subpath?: string,
  ): PackageURL {
    return new PackageURL(
      PURL_TYPE.GITHUB,
      owner,
      repo,
      version,
      undefined,
      subpath,
    )
  }

  static fromGeneric(
    name: string,
    version?: string,
    namespace?: string,
  ): PackageURL {
    return new PackageURL(PURL_TYPE.GENERIC, namespace, name, version)
  }

  with(patch: Partial<PackageURLObject>): PackageURL {
    return new PackageURL(
      patch.type ?? this.type,
      'namespace' in patch ? patch.namespace : this.namespace,
      patch.name ?? this.name,
      'version' in patch ? patch.version : this.version,
      'qualifiers' in patch ? patch.qualifiers : this.qualifiers,
      'subpath' in patch ? patch.subpath : this.subpath,
    )
  }

  toString(): string {
    return stringifyPurl(this)
  }

  toJSON(): string {
    return this.toString()
  }

  toObject(): PackageURLObject {
    return {
      type: this.type,
      ...(this.namespace !== undefined ? { namespace: this.namespace } : {}),
      name: this.name,
      ...(this.version !== undefined ? { version: this.version } : {}),
      ...(this.qualifiers !== undefined
        ? { qualifiers: { ...this.qualifiers } }
        : {}),
      ...(this.subpath !== undefined ? { subpath: this.subpath } : {}),
    }
  }

  equals(other: PackageURL | string): boolean {
    return equalsPurls(this, other)
  }

  compare(other: PackageURL | string): number {
    return comparePurls(this, other)
  }
}

export class PurlBuilder {
  private _type = ''
  private _namespace: string | undefined
  private _name = ''
  private _version: string | undefined
  private _qualifiers: QualifiersObject | undefined
  private _subpath: string | undefined

  static create(type: string, name = ''): PurlBuilder {
    const b = new PurlBuilder()
    b._type = type
    b._name = name
    return b
  }

  static npm(name: string): PurlBuilder {
    if (name.startsWith('@') && name.includes('/')) {
      const slash = name.indexOf('/')
      return PurlBuilder.create(PURL_TYPE.NPM, name.slice(slash + 1)).namespace(
        name.slice(0, slash),
      )
    }
    return PurlBuilder.create(PURL_TYPE.NPM, name)
  }

  static cargo(name: string): PurlBuilder {
    return PurlBuilder.create(PURL_TYPE.CARGO, name)
  }

  static pypi(name: string): PurlBuilder {
    return PurlBuilder.create(PURL_TYPE.PYPI, name)
  }

  static maven(groupId: string, artifactId: string): PurlBuilder {
    return PurlBuilder.create(PURL_TYPE.MAVEN, artifactId).namespace(groupId)
  }

  type(value: string): this {
    this._type = value
    return this
  }

  namespace(value: string | undefined): this {
    this._namespace = value
    return this
  }

  name(value: string): this {
    this._name = value
    return this
  }

  version(value: string | undefined): this {
    this._version = value
    return this
  }

  qualifier(key: string, value: string): this {
    this._qualifiers = { ...(this._qualifiers ?? {}), [key]: value }
    return this
  }

  qualifiers(value: QualifiersObject | undefined): this {
    this._qualifiers = value ? { ...value } : undefined
    return this
  }

  subpath(value: string | undefined): this {
    this._subpath = value
    return this
  }

  build(): PackageURL {
    return new PackageURL(
      this._type,
      this._namespace,
      this._name,
      this._version,
      this._qualifiers,
      this._subpath,
    )
  }
}

function coercePurl(input: PackageURL | string): PackageURL {
  return typeof input === 'string' ? PackageURL.fromString(input) : input
}

export function comparePurls(
  a: PackageURL | string,
  b: PackageURL | string,
): number {
  const sa = coercePurl(a).toString()
  const sb = coercePurl(b).toString()
  return sa < sb ? -1 : sa > sb ? 1 : 0
}

export function equalsPurls(
  a: PackageURL | string,
  b: PackageURL | string,
): boolean {
  return comparePurls(a, b) === 0
}

export function matchesPurl(
  candidate: PackageURL | string,
  pattern: Partial<PackageURLObject>,
): boolean {
  const purl = coercePurl(candidate)
  if (pattern.type !== undefined && purl.type !== pattern.type.toLowerCase()) {
    return false
  }
  if (pattern.namespace !== undefined && purl.namespace !== pattern.namespace) {
    return false
  }
  if (pattern.name !== undefined && purl.name !== pattern.name) {
    return false
  }
  if (pattern.version !== undefined && purl.version !== pattern.version) {
    return false
  }
  if (pattern.subpath !== undefined && purl.subpath !== pattern.subpath) {
    return false
  }
  if (pattern.qualifiers !== undefined) {
    for (const [k, v] of Object.entries(pattern.qualifiers)) {
      if (purl.qualifiers?.[k.toLowerCase()] !== v) {
        return false
      }
    }
  }
  return true
}

export function createMatcher(
  pattern: Partial<PackageURLObject>,
): (candidate: PackageURL | string) => boolean {
  return candidate => matchesPurl(candidate, pattern)
}
