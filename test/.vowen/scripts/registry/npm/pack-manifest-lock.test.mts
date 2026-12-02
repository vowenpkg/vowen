import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout } from 'node:timers/promises'

import {
  REPO_ROOT,
  VOWEN_CACHE_DIR,
} from '../../../../../.vowen/scripts/paths.mts'

interface FsHookState {
  mkdirErrorOnce?: NodeJS.ErrnoException | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.packManifestLockMocks')
const hookState: FsHookState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = hookState

const targetUrl = new URL(
  '../../../../../.vowen/scripts/registry/npm/pack-manifest-lock.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pack-manifest-lock-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.packManifestLockMocks')]
          export * from 'node:fs'
          export function mkdirSync(target, options) {
            if (state.mkdirErrorOnce && !options?.recursive) {
              const err = state.mkdirErrorOnce
              state.mkdirErrorOnce = undefined
              throw err
            }
            return realFs.mkdirSync(target, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl && specifier === 'node:fs') {
      return { shortCircuit: true, url: 'mock:pack-manifest-lock-fs' }
    }
    return nextResolve(specifier, context)
  },
})

const { withPackManifestLock } =
  await import('../../../../../.vowen/scripts/registry/npm/pack-manifest-lock.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function lockPathFor(subjectDir: string): string {
  return path.join(
    subjectDir,
    path.relative(REPO_ROOT, VOWEN_CACHE_DIR),
    'pack-manifest.lock',
  )
}

test('withPackManifestLock acquires, supports re-entrancy and distinct dirs, and releases on return or throw', async t => {
  const dir1 = mkdtempSync(path.join(os.tmpdir(), 'vowen-lock-1-'))
  const dir2 = mkdtempSync(path.join(os.tmpdir(), 'vowen-lock-2-'))
  t.after(() => {
    rmSync(dir1, { recursive: true, force: true })
    rmSync(dir2, { recursive: true, force: true })
  })

  const lock1 = lockPathFor(dir1)
  const lock2 = lockPathFor(dir2)

  const value = await withPackManifestLock(dir1, async () => {
    assert.equal(existsSync(lock1), true)
    const innerSame = await withPackManifestLock(dir1, async () => 'reentrant')
    assert.equal(innerSame, 'reentrant')
    const innerOther = await withPackManifestLock(dir2, async () => {
      assert.equal(existsSync(lock2), true)
      return 'other'
    })
    assert.equal(innerOther, 'other')
    assert.equal(existsSync(lock2), false)
    return 'done'
  })

  assert.equal(value, 'done')
  assert.equal(existsSync(lock1), false)

  await assert.rejects(
    () =>
      withPackManifestLock(dir1, async () => {
        assert.equal(existsSync(lock1), true)
        throw new Error('boom inside lock')
      }),
    /boom inside lock/u,
  )
  assert.equal(existsSync(lock1), false)
})

test('withPackManifestLock waits for contended lock release before succeeding', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lock-contend-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const lockPath = lockPathFor(dir)
  mkdirSync(lockPath, { recursive: true })

  const releaser = setTimeout(40).then(() => {
    rmSync(lockPath, { recursive: true, force: true })
  })

  const result = await withPackManifestLock(dir, async () => 'acquired')
  await releaser
  assert.equal(result, 'acquired')
  assert.equal(existsSync(lockPath), false)
})

test('withPackManifestLock throws on lock timeout and rethrows non-EEXIST mkdirSync errors', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lock-errors-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const lockPath = lockPathFor(dir)
  mkdirSync(lockPath, { recursive: true })

  let ticks = 0
  t.mock.method(Date, 'now', () => {
    ticks += 1
    return ticks === 1 ? 1000 : 100_000
  })

  await assert.rejects(
    () => withPackManifestLock(dir, async () => 'never'),
    /Pack manifest lock unavailable at/u,
  )

  rmSync(lockPath, { recursive: true, force: true })

  const permError = Object.assign(new Error('permission denied'), {
    code: 'EACCES',
  }) as NodeJS.ErrnoException
  hookState.mkdirErrorOnce = permError
  await assert.rejects(
    () => withPackManifestLock(dir, async () => 'never'),
    /permission denied/u,
  )
})
