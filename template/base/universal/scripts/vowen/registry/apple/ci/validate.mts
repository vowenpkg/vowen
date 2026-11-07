import path from 'node:path'

const MAX_CERTIFICATE_BYTES = 16 * 1024 * 1024
const MAX_CERTIFICATE_BASE64_LENGTH = Math.ceil(MAX_CERTIFICATE_BYTES / 3) * 4
const KEYCHAIN_CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u

export function parseAppleKeychainSearchList(stdout: string): string[] {
  if (!stdout.trim()) {
    return []
  }
  const lines = stdout.split(/\r?\n/u)
  if (lines.at(-1) === '') {
    lines.pop()
  }
  const keychains: string[] = []
  const seen = new Set<string>()
  for (let lineIndex = 0, { length } = lines; lineIndex < length; lineIndex++) {
    const line = lines[lineIndex]!
    // Accept quoted paths with only quote and backslash escapes.
    const match = /^\s*"((?:[^"\\\r\n]|\\["\\])*)"\s*$/u.exec(line)
    const encodedPath = match?.[1]
    if (encodedPath === undefined) {
      throw new Error('Invalid Apple keychain search list.')
    }
    let keychainPath = ''
    for (let index = 0; index < encodedPath.length; index += 1) {
      const character = encodedPath[index]!
      if (character === '\\') {
        index += 1
        const escaped = encodedPath[index]
        if (escaped !== '"' && escaped !== '\\') {
          throw new Error('Invalid Apple keychain search list.')
        }
        keychainPath += escaped
      } else {
        keychainPath += character
      }
    }
    if (
      !keychainPath ||
      !path.isAbsolute(keychainPath) ||
      KEYCHAIN_CONTROL_CHARACTERS.test(keychainPath) ||
      seen.has(keychainPath)
    ) {
      throw new Error('Invalid Apple keychain search list.')
    }
    seen.add(keychainPath)
    keychains.push(keychainPath)
  }
  if (!keychains.length) {
    throw new Error('Invalid Apple keychain search list.')
  }
  return keychains
}

export function decodeAppleSigningCertificate(base64: string): Buffer {
  // Limit the alphabet and padding without grouping the full payload.
  if (
    !base64 ||
    base64.length > MAX_CERTIFICATE_BASE64_LENGTH ||
    base64.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/u.test(base64)
  ) {
    throw new Error('Invalid Apple signing certificate data.')
  }
  const certificate = Buffer.from(base64, 'base64')
  if (
    certificate.length > MAX_CERTIFICATE_BYTES ||
    certificate.toString('base64') !== base64
  ) {
    throw new Error('Invalid Apple signing certificate data.')
  }
  return certificate
}
