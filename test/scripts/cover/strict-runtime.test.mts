import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { pathToFileURL } from 'node:url'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createStrictCoverageMirror,
  neutralizeCoverageDirectives,
  restoreCoveragePaths,
} from '../../../scripts/cover/strict.mts'
import { sourceSnapshot } from '../../../scripts/quality/source-snapshot.mts'

const runtime = process.env.VOWEN_ROLLDOWN_MODULE
if (!runtime) {
  throw new Error('Set VOWEN_ROLLDOWN_MODULE for strict coverage parser tests')
}
const { parseSync } = await import(
  new URL('./utils-index.mjs', pathToFileURL(runtime))
)

test('strict coverage removes only parsed directive comments and preserves executed values', () => {
  const source = [
    'const label = "/* c8 ignore next */";',
    'const pattern = /v8 ignore next/;',
    '/* v8 ignore start 🧪 */',
    'globalThis.result = [label, pattern.test("v8 ignore next"), 7];',
    '/* v8 ignore stop */',
  ].join('\n')
  const transformed = neutralizeCoverageDirectives(
    source,
    'fixture.mjs',
    parseSync,
  )
  const originalContext = {}
  const strictContext = {}
  vm.runInNewContext(source, originalContext)
  vm.runInNewContext(transformed.source, strictContext)
  assert.deepEqual(
    Array.from(strictContext.result),
    Array.from(originalContext.result),
  )
  assert.deepEqual(Array.from(strictContext.result), [
    '/* c8 ignore next */',
    true,
    7,
  ])
  assert.equal(transformed.directives.length, 2)
  assert.equal(transformed.source.length, source.length)
  assert.equal(
    transformed.source.indexOf('globalThis.result'),
    source.indexOf('globalThis.result'),
  )
  assert.equal(transformed.source.split('\n').length, source.split('\n').length)
})

test('strict coverage preserves CRLF and supports each directive spelling', () => {
  const source = [
    '// istanbul ignore next',
    'globalThis.result = 1;',
    '/* c8 ignore start\r\n   a multiline explanation */',
    'globalThis.result += 2;',
    '/* c8 ignore stop */',
    '// node:coverage ignore next',
    'globalThis.result += 3;',
    '// ordinary comment retained',
  ].join('\r\n')
  const transformed = neutralizeCoverageDirectives(
    source,
    'fixture.mjs',
    parseSync,
  )
  const context = {}
  vm.runInNewContext(transformed.source, context)
  assert.equal(context.result, 6)
  assert.equal(transformed.directives.length, 4)
  assert.equal(transformed.source.length, source.length)
  for (let offset = 0; offset < source.length; offset += 1) {
    if (source[offset] === '\r' || source[offset] === '\n') {
      assert.equal(transformed.source[offset], source[offset])
    }
  }
  assert.equal(
    transformed.source.endsWith('// ordinary comment retained'),
    true,
  )
})

test('strict coverage leaves sources without directives unchanged and rejects invalid syntax', () => {
  const source = 'globalThis.result = "v8 ignore next"; // ordinary comment\n'
  assert.deepEqual(
    neutralizeCoverageDirectives(source, 'fixture.mjs', parseSync),
    { source, directives: [] },
  )
  assert.throws(
    () => neutralizeCoverageDirectives('const =', 'invalid.mjs', parseSync),
    { message: 'Cannot parse strict coverage source: invalid.mjs' },
  )
})

test('strict coverage recognizes provider-supported whitespace within parsed directive comments', () => {
  const source = '/* c8\tignore\nnext */\nglobalThis.result = 42\n'
  const transformed = neutralizeCoverageDirectives(
    source,
    'fixture.mjs',
    parseSync,
  )
  const context = {}
  vm.runInNewContext(transformed.source, context)
  assert.equal(context.result, 42)
  assert.equal(transformed.directives.length, 1)
  assert.equal(transformed.source.length, source.length)
  assert.equal(
    transformed.source.indexOf('globalThis.result'),
    source.indexOf('globalThis.result'),
  )
})

test('strict coverage fails closed on raw-line hints inside observable literals', () => {
  const fixtures = [
    {
      source: 'globalThis.result = "c8 ignore start"',
      value: 'c8 ignore start',
    },
    { source: 'globalThis.result = `v8 ignore stop`', value: 'v8 ignore stop' },
    {
      source: 'globalThis.result = "c8\tignore start"',
      value: 'c8\tignore start',
    },
    {
      source: 'globalThis.result = /c8 ignore start/.test("c8 ignore start")',
      value: true,
    },
  ]
  for (const fixture of fixtures) {
    const context = {}
    vm.runInNewContext(fixture.source, context)
    assert.equal(context.result, fixture.value)
    assert.throws(
      () =>
        neutralizeCoverageDirectives(
          fixture.source,
          'unsupported.mjs',
          parseSync,
        ),
      {
        message:
          'Unsupported coverage start/stop text remains outside comments: unsupported.mjs',
      },
    )
  }
})

test('strict coverage restores disposable mirror filenames without changing measured counts', () => {
  const report = {
    '/tmp/mirror/catalog/example.mjs': {
      path: '/tmp/mirror/catalog/example.mjs',
      s: { '0': 3 },
    },
    total: { lines: { covered: 1, total: 2 } },
    '/other/file.mjs': { path: '/other/file.mjs', s: { '0': 0 } },
  }
  assert.deepEqual(restoreCoveragePaths(report, '/tmp/mirror', '/project'), {
    '/project/catalog/example.mjs': {
      path: '/project/catalog/example.mjs',
      s: { '0': 3 },
    },
    total: { lines: { covered: 1, total: 2 } },
    '/other/file.mjs': { path: '/other/file.mjs', s: { '0': 0 } },
  })
})

test('strict mirror verifies copied bytes before neutralization and preserves original executable behavior', async () => {
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'vowen-strict-mirror-'))
  const root = path.join(temporary, 'source')
  const destination = path.join(temporary, 'mirror')
  try {
    mkdirSync(path.join(root, 'packages/pasta/src'), { recursive: true })
    mkdirSync(path.join(root, 'packages/pasta/src/nested'), { recursive: true })
    const filename = 'packages/pasta/src/fixture.mjs'
    const source =
      '/* c8 ignore next */\nexport function value() { return 42 }\n'
    writeFileSync(path.join(root, filename), source)
    writeFileSync(
      path.join(root, 'packages/pasta/src/nested/notes.txt'),
      'not source',
    )
    writeFileSync(
      path.join(root, 'packages/pasta/src/nested/fixture.cjs'),
      'module.exports = 7\n',
    )
    const snapshot = sourceSnapshot(root, [
      filename,
      'packages/pasta/src/nested/fixture.cjs',
    ])
    const result = await createStrictCoverageMirror(
      root,
      destination,
      runtime,
      ['packages/pasta/src', 'packages/pasta/src'],
      snapshot,
    )
    assert.equal(result.length, 1)
    assert.equal(readFileSync(path.join(root, filename), 'utf8'), source)
    assert.equal(
      readFileSync(path.join(destination, filename), 'utf8').length,
      source.length,
    )
    assert.equal(
      (await import(pathToFileURL(path.join(destination, filename)))).value(),
      42,
    )
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
})

test('strict mirror requires a configured parser runtime', async () => {
  await assert.rejects(
    createStrictCoverageMirror('/unused', '/unused-mirror', undefined),
    /requires VOWEN_ROLLDOWN_MODULE/,
  )
})

test('strict mirror rejects a source changed after the captured snapshot', async () => {
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'vowen-strict-stale-'))
  const root = path.join(temporary, 'source')
  try {
    mkdirSync(path.join(root, 'packages/pasta/src'), { recursive: true })
    mkdirSync(path.join(root, 'packages/pasta/src'), { recursive: true })
    const filename = 'packages/pasta/src/fixture.mjs'
    writeFileSync(path.join(root, filename), 'export const value = 1\n')
    const snapshot = sourceSnapshot(root, [filename])
    writeFileSync(path.join(root, filename), 'export const value = 2\n')
    await assert.rejects(
      createStrictCoverageMirror(
        root,
        path.join(temporary, 'mirror'),
        runtime,
        ['packages/pasta/src', 'packages/pasta/src'],
        snapshot,
      ),
      {
        message: 'Coverage source snapshot is stale; rerun the measured suites',
      },
    )
    assert.equal(
      (await import(pathToFileURL(path.join(root, filename)))).value,
      2,
    )
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
})
