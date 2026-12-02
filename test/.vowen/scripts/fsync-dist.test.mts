import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  promises as fsPromises,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { fsyncDist, fsyncFile } from '../../../.vowen/scripts/fsync-dist.mts'

function mockPlatform(t: test.TestContext, platform: NodeJS.Platform): void {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: platform,
  })
  t.after(() => {
    if (original) {
      Object.defineProperty(process, 'platform', original)
    }
  })
}

test('fsyncFile syncs regular files and ignores open/sync errors while closing handle', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fsync-file-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const existingFile = path.join(dir, 'bundle.js')
  writeFileSync(existingFile, 'console.log(1)\n', 'utf8')

  await fsyncFile(existingFile)

  await fsyncFile(path.join(dir, 'does-not-exist.js'))

  let closed = false
  t.mock.method(fsPromises, 'open', async () => ({
    close: async () => {
      closed = true
    },
    sync: async () => {
      throw new Error('EPERM: operation not permitted')
    },
  }))

  await fsyncFile(existingFile)
  assert.equal(closed, true)
})

test('fsyncDist is a no-op outside darwin', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fsync-nondarwin-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  mockPlatform(t, 'linux')
  let readdirCalls = 0
  t.mock.method(fsPromises, 'readdir', async () => {
    readdirCalls += 1
    return []
  })

  await fsyncDist(dir)
  assert.equal(readdirCalls, 0)
})

test('fsyncDist recursively fsyncs regular files on darwin and skips symlinks', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fsync-dist-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  mockPlatform(t, 'darwin')

  const rootFile = path.join(dir, 'index.js')
  const subDir = path.join(dir, 'nested')
  const nestedFile = path.join(subDir, 'chunk.js')
  const emptySubDir = path.join(subDir, 'empty')
  const linkPath = path.join(dir, 'alias.js')

  mkdirSync(emptySubDir, { recursive: true })
  writeFileSync(rootFile, 'export const a = 1\n', 'utf8')
  writeFileSync(nestedFile, 'export const b = 2\n', 'utf8')
  symlinkSync(rootFile, linkPath)

  const syncedPaths: string[] = []
  const origOpen = fsPromises.open.bind(fsPromises)
  t.mock.method(
    fsPromises,
    'open',
    async (
      filePath: Parameters<typeof fsPromises.open>[0],
      flags?: Parameters<typeof fsPromises.open>[1],
    ) => {
      syncedPaths.push(String(filePath))
      return await origOpen(filePath, flags)
    },
  )

  await fsyncDist(dir)
  assert.deepEqual(syncedPaths.toSorted(), [nestedFile, rootFile].toSorted())
  assert.equal(syncedPaths.includes(linkPath), false)
})

test('fsyncDist surfaces readdir errors on darwin', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fsync-missing-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  mockPlatform(t, 'darwin')
  await assert.rejects(
    () => fsyncDist(path.join(dir, 'missing-dist')),
    /ENOENT/,
  )
})
