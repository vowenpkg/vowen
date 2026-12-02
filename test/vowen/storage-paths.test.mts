import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { storagePaths } from '../../packages/pasta/src/storage-paths.mts'
import { apply, plan } from '../../src/vowen/plan.mts'

test('storage paths belong to independent callers and support POSIX, Windows and UNC roots', () => {
  assert.deepEqual(
    storagePaths({ root: '/project/vowen', platform: 'posix' }),
    {
      root: '/project/vowen',
      cache: '/project/vowen/cache',
      state: '/project/vowen/state',
      dlx: '/project/vowen/dlx',
    },
  )
  const first = storagePaths({
    root: 'C:\\project\\vowen',
    cache: 'D:\\cache',
    platform: 'win32',
  })
  assert.deepEqual(first, {
    root: 'C:\\project\\vowen',
    cache: 'D:\\cache',
    state: 'C:\\project\\vowen\\state',
    dlx: 'C:\\project\\vowen\\dlx',
  })
  assert.equal(
    storagePaths({ root: '\\\\server\\share\\vowen', platform: 'win32' }).cache,
    '\\\\server\\share\\vowen\\cache',
  )
  assert.equal(
    storagePaths({
      root: '/second',
      state: '/private/state',
      dlx: '/tools',
      platform: 'posix',
    }).state,
    '/private/state',
  )
  assert.equal(first.cache, 'D:\\cache')
  assert.throws(() => {
    first.cache = 'changed'
  }, TypeError)
})

test('storage paths reject implicit and malformed locations without filesystem effects', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-storage-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  assert.equal(storagePaths({ root }).root, root)
  assert.deepEqual(readdirSync(root), [])
  for (const options of [
    undefined,
    {},
    { root: 'relative' },
    { root: '\\current-drive', platform: 'win32' },
    { root, cache: null },
    { root, dlx: 'relative' },
    { root, state: '\0' },
    { root, platform: 'other' },
  ]) {
    assert.throws(() => storagePaths(options), TypeError)
  }
  assert.deepEqual(readdirSync(root), [])
})

test('copied storage helper accepts project-specific roots without shared state', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-storage-copy-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  apply(plan(root, ['utility/storage-paths']))
  const copied = await import(
    pathToFileURL(path.join(root, '.vowen/scripts/lib/storage-paths.mjs')).href
  )
  assert.deepEqual(
    copied.storagePaths({ root, cache: path.join(root, 'requests') }),
    {
      root,
      cache: path.join(root, 'requests'),
      state: path.join(root, 'state'),
      dlx: path.join(root, 'dlx'),
    },
  )
})
