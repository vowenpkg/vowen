import crypto from 'node:crypto'

import { clear } from '@fleet/lib-stable/cacache/clear'
import { safeGet } from '@fleet/lib-stable/cacache/read'
import { put, remove } from '@fleet/lib-stable/cacache/write'

import {
  READER_CACHE_TTL_MS,
  READER_MAX_DIGEST_BYTES,
  READER_PROMPT_VERSION,
} from './types.mts'

import type { ReaderDigest, ReaderIdentity, ReaderSource } from './types.mts'

const READER_CACHE_PREFIX = 'keel:bounded-reader:'

export function readerDigestCacheKey(identity: ReaderIdentity): string {
  const value = JSON.stringify({
    version: READER_PROMPT_VERSION,
    repository: identity.repository,
    question: identity.question,
    provider: identity.provider,
    model: identity.model,
    sources: identity.sources.map(({ path, sha256 }) => ({
      __proto__: null,
      path,
      sha256,
    })),
    maxDigestBytes: identity.maxDigestBytes,
  })
  return `${READER_CACHE_PREFIX}${crypto.createHash('sha256').update(value).digest('hex')}`
}

function validateDigestCitation(
  citation: unknown,
  paths: ReadonlySet<string>,
): void {
  const value = citation as Record<string, unknown> | null
  if (!value || typeof value !== 'object') {
    throw new TypeError(
      'Invalid reader citation at validation: expected an object; request a new digest.',
    )
  }
  if (
    typeof value['path'] !== 'string' ||
    !paths.has(value['path']) ||
    typeof value['startLine'] !== 'number' ||
    typeof value['endLine'] !== 'number' ||
    !Number.isSafeInteger(value['startLine']) ||
    !Number.isSafeInteger(value['endLine']) ||
    value['startLine'] < 1 ||
    value['endLine'] < value['startLine'] ||
    Object.keys(value).some(
      key => !['path', 'startLine', 'endLine'].includes(key),
    )
  ) {
    throw new TypeError(
      'Invalid reader citation at validation: expected an approved path and ordered positive lines; request a new digest.',
    )
  }
}

function validateDigestShape(
  value: unknown,
  paths: ReadonlySet<string>,
  maxBytes: number,
): ReaderDigest {
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > READER_MAX_DIGEST_BYTES ||
    !value ||
    typeof value !== 'object'
  ) {
    throw new TypeError(
      'Invalid reader digest at validation: expected a bounded object; request a new digest.',
    )
  }
  const digest = value as Record<string, unknown>
  if (
    typeof digest['summary'] !== 'string' ||
    !digest['summary'].trim() ||
    !Array.isArray(digest['citations']) ||
    !Array.isArray(digest['limitations']) ||
    digest['limitations'].some(item => typeof item !== 'string') ||
    Object.keys(digest).some(
      key => !['summary', 'citations', 'limitations'].includes(key),
    )
  ) {
    throw new TypeError(
      'Invalid reader digest at validation: expected summary, citations, and limitations; request a new digest.',
    )
  }
  for (const citation of digest['citations']) {
    validateDigestCitation(citation, paths)
  }
  if (Buffer.byteLength(JSON.stringify(value)) > maxBytes) {
    throw new RangeError(
      'Oversized reader digest at validation: output exceeds the byte limit; request a smaller digest.',
    )
  }
  return value as ReaderDigest
}

export function validateReaderDigest(
  value: unknown,
  sources: readonly ReaderSource[],
  maxBytes: number,
): ReaderDigest {
  const lines = new Map(
    sources.map(source => [source.path, source.content.split(/\r?\n/).length]),
  )
  const digest = validateDigestShape(value, new Set(lines.keys()), maxBytes)
  if (
    digest['citations'].some(
      citation => citation.endLine > (lines.get(citation.path) ?? 0),
    )
  ) {
    throw new RangeError(
      'Invalid reader citation at validation: lines exceed the source snapshot; request a new digest.',
    )
  }
  return digest
}

export async function readReaderDigest(
  identity: ReaderIdentity,
): Promise<ReaderDigest | undefined> {
  const key = readerDigestCacheKey(identity)
  const entry = await safeGet(key)
  if (!entry) {
    return undefined
  }
  try {
    const storedAt = (
      entry.metadata as { storedAt?: unknown | undefined } | undefined
    )?.storedAt
    if (
      typeof storedAt !== 'number' ||
      !Number.isFinite(storedAt) ||
      storedAt > Date.now() ||
      Date.now() - storedAt >= READER_CACHE_TTL_MS ||
      entry.data.byteLength > identity.maxDigestBytes
    ) {
      throw new RangeError('Expired or oversized reader cache entry.')
    }
    return validateDigestShape(
      JSON.parse(entry.data.toString('utf8')),
      new Set(identity.sources.map(source => source.path)),
      identity.maxDigestBytes,
    )
  } catch {
    await remove(key).catch(() => undefined)
    return undefined
  }
}

export async function writeReaderDigest(
  identity: ReaderIdentity,
  digest: ReaderDigest,
): Promise<boolean> {
  try {
    validateDigestShape(
      digest,
      new Set(identity.sources.map(source => source.path)),
      identity.maxDigestBytes,
    )
    await put(readerDigestCacheKey(identity), JSON.stringify(digest), {
      metadata: { storedAt: Date.now() },
    })
    return true
  } catch {
    return false
  }
}

export async function inspectReaderDigest(
  identity: ReaderIdentity,
): Promise<ReaderDigest | undefined> {
  return await readReaderDigest(identity)
}

export async function clearReaderDigests(): Promise<void> {
  await clear({ prefix: READER_CACHE_PREFIX })
}
