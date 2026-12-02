import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import v8 from 'node:v8'

import { isMainModule } from '../../../../.vowen/scripts/process/is-main-module.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-is-main-module-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('isMainModule returns false while building a V8 startup snapshot', t => {
  const dir = makeTempDir(t)
  const target = path.join(dir, 'entry.mts')
  writeFileSync(target, '')
  t.mock.method(v8.startupSnapshot, 'isBuildingSnapshot', () => true)

  assert.equal(isMainModule(pathToFileURL(target).href, target), false)
})

test('isMainModule returns false when entry path is empty or missing from argv', t => {
  const originalArgv1 = process.argv[1]
  t.after(() => {
    if (originalArgv1 === undefined) {
      process.argv.splice(1, 1)
    } else {
      process.argv[1] = originalArgv1
    }
  })

  process.argv[1] = ''
  assert.equal(isMainModule(import.meta.url), false)
  assert.equal(isMainModule(import.meta.url, ''), false)
})

test('isMainModule resolves symlinks and defaults entryPath to process.argv[1]', t => {
  const dir = makeTempDir(t)
  const realFile = path.join(dir, 'real.mts')
  const linkFile = path.join(dir, 'link.mts')
  const otherFile = path.join(dir, 'other.mts')
  writeFileSync(realFile, '')
  writeFileSync(otherFile, '')
  symlinkSync(realFile, linkFile)

  const realUrl = pathToFileURL(realFile).href
  assert.equal(isMainModule(realUrl, linkFile), true)
  assert.equal(isMainModule(realUrl, otherFile), false)

  const originalArgv1 = process.argv[1]
  t.after(() => {
    if (originalArgv1 === undefined) {
      process.argv.splice(1, 1)
    } else {
      process.argv[1] = originalArgv1
    }
  })
  process.argv[1] = linkFile
  assert.equal(isMainModule(realUrl), true)
})

test('isMainModule returns false when realpath or URL conversion throws', t => {
  const dir = makeTempDir(t)
  const missing = path.join(dir, 'missing.mts')
  assert.equal(isMainModule(import.meta.url, missing), false)
  assert.equal(isMainModule('not-a-file-url', dir), false)
})
