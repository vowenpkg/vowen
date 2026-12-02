import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as NormalizeModule from '../../../../.vowen/scripts/paths/normalize.mts'

const WIN32_FLAG_KEY = Symbol.for('vowen.normalize.test.isWin32')
;(globalThis as Record<PropertyKey, unknown>)[WIN32_FLAG_KEY] = false

const NORMALIZE_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/paths/normalize.mts'),
).href
const PLATFORM_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/constants/platform.mts'),
).href
const MOCK_PLATFORM_URL = 'mock:normalize-platform'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === NORMALIZE_URL &&
      specifier === '../constants/platform.mts'
    ) {
      return { shortCircuit: true, url: MOCK_PLATFORM_URL }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_PLATFORM_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(PLATFORM_URL)}
          export function isWin32() {
            return Boolean(globalThis[Symbol.for('vowen.normalize.test.isWin32')])
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { foldPathForCompare, normalizePath } = (await import(
  NORMALIZE_URL
)) as typeof NormalizeModule
hooks.deregister()

test('normalizePath handles empty, single-char, and relative/absolute segments', () => {
  assert.equal(normalizePath(''), '.')
  assert.equal(normalizePath('/'), '/')
  assert.equal(normalizePath('\\'), '/')
  assert.equal(normalizePath('a'), 'a')
  assert.equal(normalizePath('.'), '.')
  assert.equal(normalizePath('..'), '..')

  assert.equal(normalizePath('///'), '/')
  assert.equal(normalizePath('//.'), '/')
  assert.equal(normalizePath('//..'), '/')
  assert.equal(normalizePath('/a'), '/a')
  assert.equal(normalizePath('\\a'), '/a')
  assert.equal(normalizePath('a/'), 'a')
  assert.equal(normalizePath('a/./b//c'), 'a/b/c')
  assert.equal(normalizePath('a/..'), '.')
  assert.equal(normalizePath('a/b/..'), 'a')
  assert.equal(normalizePath('a/b/../..'), '.')
  assert.equal(normalizePath('a/b/../../..'), '..')
  assert.equal(normalizePath('../../a/b'), '../../a/b')
  assert.equal(normalizePath('../..'), '../..')
  assert.equal(normalizePath('../a/..'), '..')
  assert.equal(normalizePath('/a/b/../../..'), '/')
  assert.equal(normalizePath('/a/..'), '/')
})

test('normalizePath handles UNC, device namespace, and Windows drive-root paths', () => {
  assert.equal(normalizePath('\\\\?\\C:\\Users\\alice'), '//?/C:/Users/alice')
  assert.equal(normalizePath('\\\\.\\pipe\\vowen'), '//pipe/vowen')
  assert.equal(normalizePath('\\\\?\\pipe\\vowen'), '//?/pipe/vowen')
  assert.equal(normalizePath('//server/share/dir'), '//server/share/dir')
  assert.equal(normalizePath('\\\\server\\share\\dir'), '//server/share/dir')
  assert.equal(normalizePath('//server'), '/server')
  assert.equal(normalizePath('//server/'), '/server')
  assert.equal(normalizePath('///server/share'), '/server/share')
  assert.equal(normalizePath('C:\\'), 'C:/')
  assert.equal(normalizePath('C:\\foo\\..'), 'C:/')
  assert.equal(normalizePath('C:'), 'C:')
})

test('normalizePath accepts Buffer and URL inputs', () => {
  assert.equal(normalizePath(Buffer.from('/tmp/a/../b')), '/tmp/b')
  assert.equal(normalizePath(new URL('file:///tmp/a/../b')), '/tmp/b')
  assert.equal(
    normalizePath(new URL('https://example.com/a/b%20c/../d')),
    '/a/d',
  )
})

test('foldPathForCompare strips trailing slashes except root', () => {
  assert.equal(foldPathForCompare('/'), '/')
  assert.equal(foldPathForCompare('/Users/Alice/'), '/Users/Alice')
  assert.equal(foldPathForCompare('a/b/'), 'a/b')
  assert.equal(foldPathForCompare('C:\\'), 'C:')
})

test('win32 mode converts MSYS drives and folds case', t => {
  const g = globalThis as Record<PropertyKey, unknown>
  g[WIN32_FLAG_KEY] = true
  t.after(() => {
    g[WIN32_FLAG_KEY] = false
  })

  assert.equal(normalizePath('/c'), 'C:/')
  assert.equal(normalizePath('/c/Users/Alice'), 'C:/Users/Alice')
  assert.equal(normalizePath('C:\\'), 'C:/')
  assert.equal(foldPathForCompare('C:\\'), 'c:')
  assert.equal(foldPathForCompare('/c/Users/Alice/'), 'c:/users/alice')
})
