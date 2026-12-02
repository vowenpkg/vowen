import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import path from 'node:path'

import { getVowenHomePath } from '../../../../paths/runtime.mts'

interface ReleaseChecksumCacheEntry {
  data: string
  integrity: string
  key: string
}

function cacheDirectory(): string {
  return path.join(getVowenHomePath(), 'cache', 'release-checksums')
}

function checksumFromKey(key: string): string {
  const match = key.match(
    /^release-checksums:fetch-verified:sha256:([a-f0-9]{64})$/,
  )
  if (!match) {
    throw new TypeError(`Invalid release-checksum cache key: ${key}`)
  }
  return match[1]!
}

function entryPath(directory: string, key: string): string {
  const keyDigest = createHash('sha256').update(key).digest('hex')
  return path.join(directory, `${keyDigest}.json`)
}

function matchesChecksum(data: Buffer, expected: string): boolean {
  const actual = createHash('sha256').update(data).digest('hex')
  return actual === expected
}

export async function safeGetReleaseChecksumCache(
  key: string,
): Promise<Buffer | undefined> {
  try {
    const expected = checksumFromKey(key)
    const serialized = await readFile(entryPath(cacheDirectory(), key), 'utf8')
    const entry = JSON.parse(serialized) as ReleaseChecksumCacheEntry
    if (
      entry.key !== key ||
      entry.integrity !== `sha256:${expected}` ||
      typeof entry.data !== 'string'
    ) {
      return undefined
    }
    const data = Buffer.from(entry.data, 'base64')
    return matchesChecksum(data, expected) ? data : undefined
  } catch {
    return undefined
  }
}

export async function putReleaseChecksumCache(
  key: string,
  data: Buffer,
): Promise<void> {
  const expected = checksumFromKey(key)
  if (!matchesChecksum(data, expected)) {
    throw new Error(
      `Release-checksum cache value failed integrity validation for ${key}`,
    )
  }

  const directory = cacheDirectory()
  await mkdir(directory, { recursive: true })
  const destination = entryPath(directory, key)
  const temporary = path.join(
    directory,
    `.${path.basename(destination)}.${randomUUID()}.tmp`,
  )
  let handle
  try {
    handle = await open(temporary, 'wx', 0o600)
    const entry: ReleaseChecksumCacheEntry = {
      data: data.toString('base64'),
      integrity: `sha256:${expected}`,
      key,
    }
    await handle.writeFile(JSON.stringify(entry), 'utf8')
    await handle.sync()
    await handle.close()
    handle = undefined
    await rename(temporary, destination)
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => {})
    }
    await unlink(temporary).catch(() => {})
    throw error
  }
}
