import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const TARGET_SUFFIX =
  'template/base/universal/test/vowen/_shared/lib/matchers.mts'
const NORMALIZE_STATE_KEY = Symbol.for('vowen.test.matchersNormalizeState')

const normalizeState = { forceEmpty: false }
;(globalThis as Record<PropertyKey, unknown>)[NORMALIZE_STATE_KEY] =
  normalizeState

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.includes(TARGET_SUFFIX) &&
      specifier.endsWith('normalize.mts')
    ) {
      return { shortCircuit: true, url: 'mock-normalize:///wrapper' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock-normalize:///wrapper') {
      const realNormalizeUrl = new URL(
        '../../../../../../../../.vowen/scripts/paths/normalize.mts',
        import.meta.url,
      ).href
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          import { normalizePath as realNormalizePath } from ${JSON.stringify(realNormalizeUrl)};
          const state = globalThis[Symbol.for('vowen.test.matchersNormalizeState')];
          export function normalizePath(value) {
            return state.forceEmpty ? '' : realNormalizePath(value);
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { toContainPathResult } =
  await import('../../../../../../../../template/base/universal/test/vowen/_shared/lib/matchers.mts')

test('toContainPathResult rejects non-string and non-string-array inputs', () => {
  for (const invalid of [null, 42, { a: 1 }, ['ok', 123]]) {
    const result = toContainPathResult(invalid, 'foo')
    assert.equal(result.pass, false)
    assert.match(
      result.message(),
      /^expected a string path or string path array, received /,
    )
  }
})

test('toContainPathResult enforces segment boundaries and normalizes separators', () => {
  assert.equal(toContainPathResult('/a/b/c', '').pass, false)
  assert.equal(toContainPathResult('C:\\foo\\bar\\baz', 'foo/bar').pass, true)
  assert.equal(toContainPathResult('foobar/baz', 'foo').pass, false)
  assert.equal(toContainPathResult('a/foobar', 'foo').pass, false)
  assert.equal(toContainPathResult('a/bfoo', 'foo').pass, false)
  // Partial match at index 0 followed by a full segment match later.
  assert.equal(toContainPathResult('foobar/foo/baz', 'foo').pass, true)
  // Leading and trailing slash boundaries on expected segment.
  assert.equal(toContainPathResult('/a/b/c', '/a/b').pass, true)
  assert.equal(toContainPathResult('a/b/c/', 'b/c/').pass, true)

  const passSingle = toContainPathResult('a/b/c', 'b')
  assert.equal(passSingle.pass, true)
  assert.equal(
    passSingle.message(),
    'expected "a/b/c" not to contain path segment "b"',
  )

  const failSingle = toContainPathResult('a/b/c', 'd')
  assert.equal(failSingle.pass, false)
  assert.equal(
    failSingle.message(),
    'expected "a/b/c" to contain path segment "d"',
  )
})

test('toContainPathResult handles arrays of paths and formats array failure/negation messages', () => {
  const passArray = toContainPathResult(['foo/bar', 'baz\\qux'], 'baz/qux')
  assert.equal(passArray.pass, true)
  assert.equal(
    passArray.message(),
    'expected ["foo/bar","baz/qux"] not to contain path segment "baz/qux"',
  )

  const failArray = toContainPathResult(['foo/bar', 'baz/qux'], 'missing')
  assert.equal(failArray.pass, false)
  assert.equal(
    failArray.message(),
    'expected ["foo/bar","baz/qux"] to contain path segment "missing"',
  )

  const emptyArray = toContainPathResult([], 'a')
  assert.equal(emptyArray.pass, false)
  assert.equal(emptyArray.message(), 'expected [] to contain path segment "a"')
})

test('toContainPathResult returns false when normalized expected path is empty', t => {
  normalizeState.forceEmpty = true
  t.after(() => {
    normalizeState.forceEmpty = false
  })

  const result = toContainPathResult('a/b/c', '')
  assert.equal(result.pass, false)
  assert.equal(result.message(), 'expected "" to contain path segment ""')
})
