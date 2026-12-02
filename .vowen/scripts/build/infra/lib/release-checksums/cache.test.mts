import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import { clearPath, setPath } from '../../../../paths/runtime.mts'

import {
  putReleaseChecksumCache,
  safeGetReleaseChecksumCache,
} from './cache.mts'

function cacheKey(data: Buffer): string {
  const digest = createHash('sha256').update(data).digest('hex')
  return `release-checksums:fetch-verified:sha256:${digest}`
}

async function setCacheHome(t: test.TestContext): Promise<string> {
  const home = path.join(
    process.cwd(),
    'build',
    'temp',
    `release-checksum-cache-test-${randomUUID()}`,
  )
  await mkdir(home, { recursive: true })
  setPath('socket-user-dir', home)
  t.after(async () => {
    clearPath('socket-user-dir')
    await rm(home, { force: true, recursive: true })
  })
  return home
}

test('release-checksum cache returns hits and misses', async t => {
  await setCacheHome(t)
  const data = Buffer.from('cached release asset')
  const key = cacheKey(data)

  assert.equal(await safeGetReleaseChecksumCache(key), undefined)
  await putReleaseChecksumCache(key, data)
  assert.deepEqual(await safeGetReleaseChecksumCache(key), data)
  assert.equal(
    await safeGetReleaseChecksumCache(
      `release-checksums:fetch-verified:sha256:${'0'.repeat(64)}`,
    ),
    undefined,
  )
})

test('release-checksum cache treats corrupted entries as misses', async t => {
  const home = await setCacheHome(t)
  const data = Buffer.from('verified asset')
  const key = cacheKey(data)
  await putReleaseChecksumCache(key, data)

  const keyDigest = createHash('sha256').update(key).digest('hex')
  const entryPath = path.join(
    home,
    'cache',
    'release-checksums',
    `${keyDigest}.json`,
  )
  const entry = JSON.parse(await readFile(entryPath, 'utf8')) as {
    data: string
  }
  entry.data = Buffer.from('tampered asset').toString('base64')
  await writeFile(entryPath, JSON.stringify(entry))

  assert.equal(await safeGetReleaseChecksumCache(key), undefined)
})

test('release-checksum cache propagates write failures', async t => {
  const base = path.join(
    process.cwd(),
    'build',
    'temp',
    `release-checksum-cache-test-${randomUUID()}`,
  )
  const homeFile = `${base}-file`
  await mkdir(path.dirname(base), { recursive: true })
  await writeFile(homeFile, 'not a directory')
  setPath('socket-user-dir', homeFile)
  t.after(async () => {
    clearPath('socket-user-dir')
    await rm(homeFile, { force: true })
  })

  const data = Buffer.from('verified asset')
  await assert.rejects(putReleaseChecksumCache(cacheKey(data), data))
})
