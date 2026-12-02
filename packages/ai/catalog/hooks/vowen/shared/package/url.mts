export interface PackageURL {
  type: string
  namespace?: string | undefined
  name: string
  version?: string | undefined
  qualifiers?: Record<string, string> | undefined
  subpath?: string | undefined
}

export function parseNpmSpecifier(input: string): {
  namespace?: string | undefined
  name: string
  version?: string | undefined
} {
  const value = input.trim()
  const slash = value.startsWith('@') ? value.indexOf('/') : -1
  const versionAt = value.lastIndexOf('@')
  const hasVersion = versionAt > (slash === -1 ? 0 : slash)
  const specifier = hasVersion ? value.slice(0, versionAt) : value
  const version = hasVersion ? value.slice(versionAt + 1) : undefined
  if (specifier.startsWith('@')) {
    const separator = specifier.indexOf('/')
    if (separator <= 1 || separator === specifier.length - 1) {
      return { name: '' }
    }
    return {
      namespace: specifier.slice(0, separator),
      name: specifier.slice(separator + 1),
      ...(version === undefined ? {} : { version }),
    }
  }
  return {
    name: specifier,
    ...(version === undefined ? {} : { version }),
  }
}

export function stringify(purl: PackageURL): string {
  const type = encode(purl.type.toLowerCase())
  const namespace = purl.namespace
    ? `${purl.namespace.split('/').map(encode).join('/')}/`
    : ''
  let result = `pkg:${type}/${namespace}${encode(purl.name)}`
  if (purl.version) {
    result += `@${encode(purl.version)}`
  }
  if (purl.qualifiers && Object.keys(purl.qualifiers).length > 0) {
    const qualifiers = Object.keys(purl.qualifiers)
      .toSorted()
      .map(
        key => `${encode(key.toLowerCase())}=${encode(purl.qualifiers![key]!)}`,
      )
      .join('&')
    result += `?${qualifiers}`
  }
  if (purl.subpath) {
    result += `#${purl.subpath.split('/').map(encode).join('/')}`
  }
  return result
}

function encode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}
