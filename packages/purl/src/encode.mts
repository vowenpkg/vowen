/**
 * @file Percent encoding/decoding, injection-character guards, and component
 *   normalizers per the Package URL specification.
 */

import { PurlError, PurlInjectionError } from './types.mts'
import type { QualifiersInput, QualifiersObject } from './types.mts'

const HEX_UPPER = '0123456789ABCDEF'

/**
 * Find the first control / null / bidi-override injection char code in a
 * string. Returns -1 when clean.
 */
export function findInjectionCharCode(value: string): number {
  for (let i = 0, { length } = value; i < length; i += 1) {
    const code = value.charCodeAt(i)
    if (
      code <= 0x1f ||
      code === 0x7f ||
      (code >= 0x80 && code <= 0x9f) ||
      (code >= 0x20_2a && code <= 0x20_2e) ||
      (code >= 0x20_66 && code <= 0x20_69)
    ) {
      return code
    }
  }
  return -1
}

export function containsInjectionCharacters(value: string): boolean {
  return findInjectionCharCode(value) !== -1
}

export function formatInjectionChar(code: number): string {
  return `U+${code.toString(16).toUpperCase().padStart(4, '0')}`
}

export function assertNoInjection(value: string, label: string): void {
  const bad = findInjectionCharCode(value)
  if (bad !== -1) {
    throw new PurlInjectionError(
      `purl ${label} contains forbidden control character ${formatInjectionChar(bad)}`,
      bad,
    )
  }
}

export function decodePurlComponent(raw: string, label: string): string {
  assertNoInjection(raw, label)
  if (!raw.includes('%')) {
    return raw
  }
  try {
    const decoded = decodeURIComponent(raw)
    assertNoInjection(decoded, label)
    return decoded
  } catch (error) {
    if (error instanceof PurlInjectionError) {
      throw error
    }
    throw new PurlError(
      `purl ${label} contains malformed percent-encoding`,
      'PURL_ENCODING',
    )
  }
}

function isUnreservedAscii(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    (code >= 0x30 && code <= 0x39) ||
    code === 0x2d || // -
    code === 0x2e || // .
    code === 0x5f || // _
    code === 0x7e // ~
  )
}

function encodeUtf8Segment(value: string, allowColon: boolean): string {
  let out = ''
  const bytes = Buffer.from(value, 'utf8')
  for (let i = 0, { length } = bytes; i < length; i += 1) {
    const b = bytes[i]!
    if (isUnreservedAscii(b) || (allowColon && b === 0x3a)) {
      out += String.fromCharCode(b)
    } else {
      out += `%${HEX_UPPER[b >> 4]}${HEX_UPPER[b & 0x0f]}`
    }
  }
  return out
}

export function encodeSegment(value: string): string {
  return encodeUtf8Segment(value, true)
}

export function encodeNamespace(namespace: string): string {
  return namespace
    .split('/')
    .map(part => encodeSegment(part))
    .join('/')
}

export function encodeName(name: string): string {
  return encodeSegment(name)
}

export function encodeVersion(version: string): string {
  return encodeSegment(version)
}

export function encodeQualifierValue(value: string): string {
  let out = ''
  const bytes = Buffer.from(value, 'utf8')
  for (let i = 0, { length } = bytes; i < length; i += 1) {
    const b = bytes[i]!
    if (isUnreservedAscii(b) || b === 0x3a || b === 0x2f) {
      out += String.fromCharCode(b)
    } else {
      out += `%${HEX_UPPER[b >> 4]}${HEX_UPPER[b & 0x0f]}`
    }
  }
  return out
}

export function encodeSubpath(subpath: string): string {
  return subpath
    .split('/')
    .map(part => encodeSegment(part))
    .join('/')
}

const QUALIFIER_KEY_RE = /^[a-z][a-z0-9._-]*$/u

export function normalizeQualifiers(
  input: QualifiersInput,
): QualifiersObject | undefined {
  if (input === undefined) {
    return undefined
  }
  const entries: Array<[string, string]> = []
  if (input instanceof URLSearchParams || input instanceof Map) {
    for (const [k, v] of input.entries()) {
      entries.push([k, v])
    }
  } else {
    for (const [k, v] of Object.entries(input)) {
      if (v !== undefined) {
        entries.push([k, String(v)])
      }
    }
  }
  const normalized: Array<[string, string]> = []
  for (const [rawKey, rawVal] of entries) {
    assertNoInjection(rawKey, 'qualifier key')
    assertNoInjection(rawVal, 'qualifier value')
    const key = rawKey.trim().toLowerCase()
    if (!key) {
      throw new PurlError('purl qualifier key must not be empty')
    }
    if (!QUALIFIER_KEY_RE.test(key)) {
      throw new PurlError(
        `purl qualifier key "${key}" must start with an ascii letter and contain only [a-z0-9._-]`,
      )
    }
    if (rawVal === '') {
      continue
    }
    normalized.push([key, rawVal])
  }
  if (normalized.length === 0) {
    return undefined
  }
  normalized.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const out: QualifiersObject = Object.create(null) as QualifiersObject
  for (const [k, v] of normalized) {
    out[k] = v
  }
  return out
}

export function normalizeSubpath(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined
  }
  assertNoInjection(raw, 'subpath')
  const parts = raw
    .split('/')
    .map(part => part.trim())
    .filter(part => part !== '' && part !== '.')
  for (const part of parts) {
    if (part === '..') {
      throw new PurlError('purl subpath must not contain ".." segments')
    }
  }
  return parts.length > 0 ? parts.join('/') : undefined
}
