import { open, realpath, stat } from 'node:fs/promises'
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import type { SearchEvidence } from './types.mts'

const MAX_FILE_BYTES = 1024 * 1024
const MAX_EXCERPT_BYTES = 512
const MAX_EVIDENCE_BYTES = 32 * 1024
const MAX_RECORDS = 32

function truncateUtf8(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text)
  if (bytes.length <= maxBytes) {
    return text
  }
  let end = maxBytes
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) {
    end -= 1
  }
  return bytes.subarray(0, end).toString('utf8')
}

function insideRoot(root: string, file: string): boolean {
  const relative = normalizePath(path.relative(root, file))
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith('../') &&
    !path.isAbsolute(relative)
  )
}

function excludedPath(relative: string): boolean {
  const segments = normalizePath(relative).toLowerCase().split('/')
  return segments.some(
    segment =>
      [
        '.git',
        '.env',
        'node_modules',
        'dist',
        'build',
        'coverage',
        '.cache',
        'secrets',
        'credentials',
      ].includes(segment) ||
      segment.startsWith('.env.') ||
      segment.endsWith('.pem') ||
      segment.endsWith('.key'),
  )
}

async function boundedSource(file: string): Promise<string | undefined> {
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1)
    const result = await handle.read(buffer, 0, buffer.length, 0)
    return result.bytesRead > MAX_FILE_BYTES
      ? undefined
      : buffer.subarray(0, result.bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

function validatedExcerpt(
  source: string,
  entry: SearchEvidence,
): string | undefined {
  const line = entry.line
  if (line !== undefined && (!Number.isSafeInteger(line) || line < 1)) {
    return undefined
  }
  const sourceLine =
    line === undefined ? undefined : source.split(/\r?\n/u)[line - 1]
  if (line !== undefined && sourceLine === undefined) {
    return undefined
  }
  const excerpt = truncateUtf8(entry.text, MAX_EXCERPT_BYTES)
  // oxlint-disable-next-line keel/no-source-sniffing -- verify FFF excerpt.
  return excerpt && !(sourceLine ?? source).includes(excerpt.trim())
    ? undefined
    : excerpt
}

async function validateEntry(
  realRoot: string,
  entry: SearchEvidence,
): Promise<SearchEvidence | undefined> {
  if (
    typeof entry.path !== 'string' ||
    typeof entry.text !== 'string' ||
    entry.path.includes('\0')
  ) {
    return undefined
  }
  const candidate = path.resolve(realRoot, normalizePath(entry.path))
  if (!insideRoot(realRoot, candidate)) {
    return undefined
  }
  const realFile = await realpath(candidate)
  const relative = normalizePath(path.relative(realRoot, realFile))
  if (!insideRoot(realRoot, realFile) || excludedPath(relative)) {
    return undefined
  }
  const fileStat = await stat(realFile)
  if (!fileStat.isFile() || fileStat.size > MAX_FILE_BYTES) {
    return undefined
  }
  const source = await boundedSource(realFile)
  if (source === undefined) {
    return undefined
  }
  const excerpt = validatedExcerpt(source, entry)
  if (excerpt === undefined) {
    return undefined
  }
  return {
    path: relative,
    ...(entry.line === undefined ? {} : { line: entry.line }),
    text: excerpt,
  }
}

export async function validateSearchEvidence(
  root: string,
  entries: readonly SearchEvidence[],
  signal: AbortSignal,
): Promise<readonly SearchEvidence[]> {
  const realRoot = await realpath(root)
  const accepted: SearchEvidence[] = []
  const seen = new Set<string>()
  let remaining = MAX_EVIDENCE_BYTES
  for (let index = 0, { length } = entries; index < length; index += 1) {
    const entry = entries[index]!
    if (signal.aborted || accepted.length >= MAX_RECORDS || remaining <= 0) {
      break
    }
    try {
      const acceptedEntry = await validateEntry(realRoot, entry)
      if (acceptedEntry === undefined) {
        continue
      }
      const key = `${acceptedEntry.path}:${acceptedEntry.line ?? 0}:${acceptedEntry.text}`
      if (seen.has(key)) {
        continue
      }
      const cost =
        Buffer.byteLength(acceptedEntry.path) +
        Buffer.byteLength(acceptedEntry.text) +
        32
      if (cost > remaining) {
        continue
      }
      seen.add(key)
      remaining -= cost
      accepted.push(acceptedEntry)
    } catch {
      continue
    }
  }
  return accepted
}
