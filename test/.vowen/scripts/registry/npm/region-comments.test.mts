import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface RolldownMockState {
  throwOnParse: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.regionCommentsMocks')
const mockState: RolldownMockState = {
  throwOnParse: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const realRolldownUtilsUrl = import.meta.resolve('rolldown/utils')

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:region-comments-rolldown-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realRolldownUtils from ${JSON.stringify(realRolldownUtilsUrl)}
          const state = globalThis[Symbol.for('vowen.test.regionCommentsMocks')]
          export function parseSync(filename, source) {
            if (state.throwOnParse) {
              throw new Error('simulated parseSync failure')
            }
            return realRolldownUtils.parseSync(filename, source)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === 'rolldown/utils' &&
      context.parentURL?.endsWith('/region-comments.mts')
    ) {
      return { shortCircuit: true, url: 'mock:region-comments-rolldown-utils' }
    }
    return nextResolve(specifier, context)
  },
})

const { normalizeBundleRegionComments } =
  await import('../../../../../.vowen/scripts/registry/npm/region-comments.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

test('returns non-JS files and non-UTF-8 buffers unchanged', () => {
  const tsBytes = Buffer.from('//#region a\nconst x = 1\n//#endregion\n')
  assert.equal(normalizeBundleRegionComments('bundle.ts', tsBytes), tsBytes)
  assert.equal(normalizeBundleRegionComments('bundle', tsBytes), tsBytes)

  const nonUtf8 = Buffer.from([0xff, 0xfe, 0xfd])
  assert.equal(normalizeBundleRegionComments('bundle.js', nonUtf8), nonUtf8)
})

test('returns syntactically invalid JS unchanged', () => {
  const invalid = Buffer.from('//#region broken\nconst =\n//#endregion\n')
  assert.equal(normalizeBundleRegionComments('bundle.js', invalid), invalid)
})

test('keeps non-region comments, block comments, and inline region comments', () => {
  const source = [
    '/*#region block*/',
    '// #region spaced',
    '// regular comment',
    '//#regional marker',
    '//#endregionextra',
    'const value = 1 //#region inline',
    'export { value }',
    '',
  ].join('\n')
  const bytes = Buffer.from(source, 'utf8')
  assert.equal(normalizeBundleRegionComments('bundle.mjs', bytes), bytes)
})

test('strips standalone //#region and //#endregion comments across JS extensions and line endings', () => {
  const input = [
    '//#region header',
    'const a = 1',
    '  \t//#endregion header',
    '//#region',
    'const b = 2',
    '\t//#endregion\t',
    '//#region',
  ].join('\n')
  const expected = ['const a = 1', 'const b = 2', ''].join('\n')

  const result = normalizeBundleRegionComments(
    'bundle.cjs',
    Buffer.from(input, 'utf8'),
  )
  assert.equal(result.toString('utf8'), expected)
})

test('strips CRLF region comments and leaves lone mid-file CR region comments intact', () => {
  const crlf = '//#region win\r\nconst x = 1\r\n//#endregion win\r\n'
  assert.equal(
    normalizeBundleRegionComments(
      'bundle.js',
      Buffer.from(crlf, 'utf8'),
    ).toString('utf8'),
    'const x = 1\r\n',
  )

  const loneCrMidFile = '//#region lone\rconst x = 1\n'
  const loneCrBytes = Buffer.from(loneCrMidFile, 'utf8')
  assert.equal(
    normalizeBundleRegionComments('bundle.js', loneCrBytes),
    loneCrBytes,
  )

  const loneCrEof = 'const x = 1\n//#endregion lone\r'
  assert.equal(
    normalizeBundleRegionComments(
      'bundle.js',
      Buffer.from(loneCrEof, 'utf8'),
    ).toString('utf8'),
    'const x = 1\n',
  )
})

test('returns original buffer if parseSync throws unexpectedly', () => {
  const bytes = Buffer.from('//#region test\nconst a = 1\n', 'utf8')
  mockState.throwOnParse = true
  try {
    assert.equal(normalizeBundleRegionComments('bundle.js', bytes), bytes)
  } finally {
    mockState.throwOnParse = false
  }
})
