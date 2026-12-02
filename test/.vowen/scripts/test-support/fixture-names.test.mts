import assert from 'node:assert/strict'
import test from 'node:test'

import {
  FIXTURE_NAME_ALLOW_FILE,
  FIXTURE_NAME_ALLOW_LINE,
  FIXTURE_NAME_FIX,
  findStaleFixtureMarkers,
  scanFixtureNames,
} from '../../../../.vowen/scripts/test-support/fixture-names.mts'

test('exported fixture-name constants describe allow markers and fix guidance', () => {
  assert.equal(FIXTURE_NAME_ALLOW_LINE, 'fixture-name: allow')
  assert.equal(FIXTURE_NAME_ALLOW_FILE, 'fixture-name: allow-file')
  assert.ok(FIXTURE_NAME_FIX.includes('example.js'))
})

test('scanFixtureNames detects single-letter files and bare segments while sparing valid non-path spans', () => {
  const source = [
    "const fileA = './x.js'", // fixture-name: allow
    'const fileB = "dist/data/y.mts"', // fixture-name: allow
    'const bare = `/path/to/x`', // fixture-name: allow
    'const escaped = "dir\\"/a.ts"', // fixture-name: allow
    "const algebra = 'a/b/c'",
    "const singleBare = 'x'",
    "const multiOnly = 'example/helper.js'",
    "const goMod = 'golang.org/x/sys'",
    "const url = 'https://example.com/x/y'",
    "const codeSpan = 'const r = /x/g; const q = a / b;'",
    "const regexLit = '/foo/g'",
    "const nonRegexFlag = '/foo/x'", // fixture-name: allow
  ].join('\n')

  assert.deepEqual(scanFixtureNames(source), [
    { line: 1, span: './x.js', segment: 'x.js' },
    { line: 2, span: 'dist/data/y.mts', segment: 'y.mts' },
    { line: 3, span: '/path/to/x', segment: 'x' },
    { line: 4, span: 'dir\\"/a.ts', segment: 'a.ts' },
    { line: 12, span: '/foo/x', segment: 'x' },
  ])
})

test('scanFixtureNames spares drive letters only under drive-subject test titles', () => {
  const source = [
    "describe('MSYS drive letters', () => {",
    "  const ok = '/c/tools/bin'",
    "  const bad = '/c/alpha/b'", // fixture-name: allow
    "  it('maps Cygwin drive /c/tools/bin', () => {",
    "    const alsoOk = '/c/tools/bin'",
    '  })',
    '})',
    "it.skip('regular posix paths', () => {",
    "  const home = '/c/tools/bin'", // fixture-name: allow
    '})',
  ].join('\n')

  assert.deepEqual(scanFixtureNames(source), [
    { line: 3, span: '/c/alpha/b', segment: 'b' },
    { line: 9, span: '/c/tools/bin', segment: 'c' },
  ])
})

test('scanFixtureNames honors line and file allow markers', () => {
  const withLineAllow = [
    `const ok = './x.js' // ${FIXTURE_NAME_ALLOW_LINE}`, // fixture-name: allow
    "const flagged = './z.ts'", // fixture-name: allow
  ].join('\n')

  assert.deepEqual(scanFixtureNames(withLineAllow), [
    { line: 2, span: './z.ts', segment: 'z.ts' },
  ])

  const withFileAllow = [
    `// ${FIXTURE_NAME_ALLOW_FILE}`,
    "const ignored = './x.js'", // fixture-name: allow
  ].join('\n')

  assert.deepEqual(scanFixtureNames(withFileAllow), [])
})

test('findStaleFixtureMarkers reports unused line and file markers without misreading marker prose', () => {
  const source = [
    `// ${FIXTURE_NAME_ALLOW_FILE}`,
    `const clean = 'example.js' // ${FIXTURE_NAME_ALLOW_LINE}`,
    `const proseOnly = 'example.js' // ${FIXTURE_NAME_ALLOW_LINE} for './x.js'`, // fixture-name: allow
    `const needed = './x.js' // ${FIXTURE_NAME_ALLOW_LINE}`, // fixture-name: allow
    "describe('cygwin drive paths', () => {",
    `  const drive = '/c/tools/bin' // ${FIXTURE_NAME_ALLOW_LINE}`,
    '})',
  ].join('\n')

  assert.deepEqual(findStaleFixtureMarkers(source), [
    { kind: 'line', line: 2 },
    { kind: 'line', line: 3 },
    { kind: 'line', line: 6 },
    { kind: 'file', line: 1 },
  ])

  const activeFileAllow = [
    `// ${FIXTURE_NAME_ALLOW_FILE}`,
    "const unmarked = './x.js'", // fixture-name: allow
  ].join('\n')

  assert.deepEqual(findStaleFixtureMarkers(activeFileAllow), [])
})
