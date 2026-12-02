import crypto from 'node:crypto'

import { scanSecretValues } from '../../../../../packages/ai/catalog/hooks/vowen/_shared/token-patterns.mts'

export interface ReviewSlice {
  readonly digest: string
  readonly path: string
  readonly text: string
  readonly truncated: boolean
}

// Match a macOS, Linux, or Windows user-home prefix.
const PRIVATE_PATH =
  /(?:\/Users\/[^/\\]+|\/home\/[^/\\]+|[A-Z]:[\\/]+Users[\\/]+[^/\\]+)/giu
// Match role-prefixed prompt text after an optional diff marker.
const PROMPT_LIKE = /(?:^|\n)[ +-]*(?:assistant|developer|system|tool)\s*:/iu

export interface SanitizedReviewText {
  readonly accepted: boolean
  readonly text: string
}

export function sanitizeReviewText(text: string): SanitizedReviewText {
  return {
    accepted:
      !text.includes('\0') &&
      scanSecretValues(text) === undefined &&
      !PROMPT_LIKE.test(text),
    text: text.replace(PRIVATE_PATH, '<private-path>'),
  }
}

export function truncateReviewText(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text)
  if (bytes.length <= maxBytes) {
    return text
  }
  let end = Math.max(0, maxBytes)
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) {
    end -= 1
  }
  return bytes.subarray(0, end).toString('utf8')
}

export function extractReviewSlices(
  files: ReadonlyArray<{ readonly path: string; readonly patch: string }>,
  options?: { maxBytes?: number | undefined } | undefined,
): {
  readonly rejected: readonly string[]
  readonly slices: readonly ReviewSlice[]
} {
  const configuration = { __proto__: null, ...options }
  const { maxBytes = 48 * 1024 } = configuration

  const rejected: string[] = []
  const slices: ReviewSlice[] = []
  let remaining = maxBytes
  const sortedFiles = [...files].toSorted((a, b) =>
    a.path.localeCompare(b.path),
  )
  for (let index = 0, { length } = sortedFiles; index < length; index += 1) {
    const file = sortedFiles[index]!
    const sanitizedPath = sanitizeReviewText(file.path)
    if (!sanitizedPath.accepted) {
      rejected.push('<sensitive-path>')
      continue
    }
    const sanitized = sanitizeReviewText(file.patch)
    if (!sanitized.accepted) {
      rejected.push(file.path)
      continue
    }
    const included = truncateReviewText(sanitized.text, remaining)
    if (included.length === 0) {
      break
    }
    remaining -= Buffer.byteLength(included)
    slices.push({
      digest: crypto.createHash('sha256').update(included).digest('hex'),
      path: sanitizedPath.text,
      text: included,
      truncated: included.length < sanitized.text.length,
    })
    if (remaining <= 0) {
      break
    }
  }
  return { rejected, slices }
}
