import { Buffer } from 'node:buffer'

const MAX_JSON_BYTES = 10 * 1024 * 1024
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function parseRemoteJson(json: string): unknown {
  if (Buffer.byteLength(json, 'utf8') > MAX_JSON_BYTES) {
    throw new Error('JSON string exceeds maximum size limit')
  }
  try {
    return JSON.parse(json, (key: string, value: unknown) => {
      if (DANGEROUS_KEYS.has(key)) {
        throw new Error(
          'JSON contains potentially malicious prototype pollution keys',
        )
      }
      return value
    })
  } catch (error) {
    throw new Error(`Failed to parse JSON: ${error}`)
  }
}
