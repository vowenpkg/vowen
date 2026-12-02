import test from 'node:test'
import assert from 'node:assert/strict'
import { unreachableModules } from '../../../packages/pasta/rolldown/plugins/unreachable.mts'
import { sourceOverride } from '../../../packages/pasta/rolldown/plugins/source-override.mts'
import { outputPolicy } from '../../../packages/pasta/rolldown/plugins/output-policy.mts'
import { buildReport } from '../../../packages/pasta/rolldown/plugins/build-report.mts'
import { directCjsCalls } from '../../../packages/pasta/rolldown/plugins/direct-cjs-calls.mts'
import { parseAst } from 'rolldown/parseAst'

function chunk(fileName, options = {}) {
  return {
    type: 'chunk',
    fileName,
    code: 'export{}',
    imports: [],
    dynamicImports: [],
    modules: {},
    ...options,
  }
}

test('unreachable stubs reject invalid exports and expose throwing default and reserved-name exports', async () => {
  assert.throws(
    () =>
      unreachableModules({
        missing: { reason: 'disabled', exports: ['bad-name'] },
      }),
    {
      message: 'Invalid or duplicate stub export',
    },
  )
  const plugin = unreachableModules({
    disabled: { reason: 'disabled', exports: ['default', 'class'] },
  })
  assert.equal(plugin.resolveId('unrelated'), null)
  assert.equal(plugin.load('unrelated'), null)
  const resolved = plugin.resolveId('disabled')
  assert.equal(resolved.moduleSideEffects, false)
  assert.equal(plugin.load(resolved.id + '-missing'), null)
  const source = plugin.load(resolved.id)
  const exports = await import(
    'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
  )
  assert.deepEqual(Object.keys(exports), ['class', 'default'])
  assert.throws(() => exports.default(), {
    message: 'Unreachable module executed',
  })
  assert.throws(() => exports.class(), {
    message: 'Unreachable module executed',
  })
  const errors = []
  plugin.generateBundle.call(
    { error: message => errors.push(message) },
    {},
    {
      asset: { type: 'asset', fileName: 'metadata.json', source: '{}' },
      entry: chunk('entry.mjs', {
        modules: {
          'ordinary.mjs': { renderedLength: 5 },
          [resolved.id]: { renderedLength: 0 },
        },
      }),
    },
  )
  assert.deepEqual(errors, [])
})

test('source overrides reject incomplete identity proofs before reading any upstream source', () => {
  const valid = {
    sha256: 'a'.repeat(64),
    code: 'export default 1',
    reason: 'owned fixture',
  }
  for (const overrides of [
    { relative: valid },
    { '/owned/module.mjs': { ...valid, sha256: 'not-a-hash' } },
    { '/owned/module.mjs': { ...valid, code: null } },
    { '/owned/module.mjs': { ...valid, reason: '' } },
  ]) {
    assert.throws(() => sourceOverride(overrides), {
      message: 'Overrides need an absolute file, SHA-256, code, and reason',
    })
  }
})

test('output graph policy rejects excessive chunks and allows unrelated static and dynamic imports', () => {
  const errors = []
  const context = { error: message => errors.push(message) }
  const bundle = {
    a: chunk('a.mjs', { imports: ['node:path'], dynamicImports: ['node:url'] }),
    b: chunk('b.mjs'),
    asset: { type: 'asset', fileName: 'ignored.txt', source: 'not JavaScript' },
  }
  outputPolicy({ maxChunks: 1 }).generateBundle.call(context, {}, bundle)
  assert.deepEqual(errors, ['Chunk budget exceeded: 2 > 1'])
  errors.length = 0
  outputPolicy({
    maxChunks: 2,
    maxBytes: 16,
    forbidImports: ['node:fs'],
  }).generateBundle.call(context, {}, bundle)
  assert.deepEqual(errors, [])
})

test('build reports supply missing export lists and count UTF-8 output bytes', () => {
  const assets = []
  buildReport({ fileName: 'owned-report.json' }).generateBundle.call(
    { emitFile: asset => assets.push(asset) },
    {},
    {
      entry: chunk('entry.mjs', {
        code: 'π',
        imports: ['node:path'],
        modules: { 'owned.mjs': { renderedLength: 2 } },
      }),
      asset: { type: 'asset', fileName: 'unrelated.bin', source: 'owned' },
    },
  )
  assert.equal(assets.length, 1)
  assert.equal(assets[0].type, 'asset')
  assert.equal(assets[0].fileName, 'owned-report.json')
  assert.deepEqual(JSON.parse(assets[0].source), {
    schemaVersion: 1,
    chunks: [
      {
        fileName: 'entry.mjs',
        bytes: 2,
        imports: ['node:path'],
        dynamicImports: [],
        modules: [
          {
            id: 'owned.mjs',
            renderedBytes: 2,
            renderedExports: [],
            removedExports: [],
          },
        ],
      },
    ],
  })
})

test('directCjsCalls rejects invalid options and keeps indirect eval and this-using exports indirect', () => {
  for (const invalid of [
    { autoDetect: 1 },
    { bindings: 'raw' },
    { bindings: [''] },
    { bindings: ['.a'] },
    { bindings: ['a.'] },
    { exclude: [42] },
  ]) {
    assert.throws(() => directCjsCalls(invalid as never), /Invalid/)
  }

  const plugin = directCjsCalls()
  assert.equal(plugin.name, 'vowen-direct-cjs-calls')
  const chunkCode = [
    'var require_lib = __commonJSMin(exports => {',
    '  exports.safe = function(x) { return x + 1 };',
    '  exports.usesThis = function() { return this };',
    '});',
    'var import_lib = require_lib();',
    'export const out = () => [(0, import_lib.safe)(1), (0, import_lib.usesThis)(), (0, eval)("1")];',
  ].join('\n')
  const rendered = plugin.renderChunk.call(
    { parse: input => parseAst(input) },
    chunkCode,
    {},
    { sourcemap: true },
  )
  assert.match(rendered.code, /import_lib\.safe\(1\)/)
  assert.match(rendered.code, /\(0, import_lib\.usesThis\)\(\)/)
  assert.match(rendered.code, /\(0, eval\)\("1"\)/)
  assert.equal(rendered.map.version, 3)
})
