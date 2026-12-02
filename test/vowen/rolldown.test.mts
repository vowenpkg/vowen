import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { rolldown as bundleWithRolldown } from 'rolldown'
import { vowenReplacements } from '../../packages/pasta/rolldown/build.mts'
import { buildReport } from '../../packages/pasta/rolldown/plugins/build-report.mts'
import { exactAlias } from '../../packages/pasta/rolldown/plugins/exact-alias.mts'
import { outputPolicy } from '../../packages/pasta/rolldown/plugins/output-policy.mts'
import { sourceOverride } from '../../packages/pasta/rolldown/plugins/source-override.mts'
import { unreachableModules } from '../../packages/pasta/rolldown/plugins/unreachable.mts'
import { normalizeBundleRegions } from '../../.config/rolldown/bundle/regions.mts'
const runtime = process.env.VOWEN_ROLLDOWN_MODULE

test('bundle region paths are normalized without a shared utility package', () => {
  assert.equal(
    normalizeBundleRegions(
      '//#region C:\\repo\\node_modules\\pkg\\dist\\index.js',
    ),
    '//#region node_modules/pkg/dist/index.js',
  )
  assert.equal(
    normalizeBundleRegions('//#region /repo/src/index.mjs'),
    '//#region /repo/src/index.mjs',
  )
})

async function build(code, options) {
  const { rolldown: buildRolldown } = await import(pathToFileURL(runtime))
  const bundle = await buildRolldown({
    input: 'fixture:entry',
    experimental: { importAttributes: true },
    plugins: [
      {
        name: 'fixture',
        resolveId: id => (id === 'fixture:entry' ? id : null),
        load: id => (id === 'fixture:entry' ? code : null),
      },
      vowenReplacements(options),
    ],
  })
  try {
    return await bundle.generate({ format: 'esm' })
  } finally {
    await bundle.close()
  }
}
test(
  'Rolldown replaces a package, removes dead stub, and emits evidence',
  { skip: !runtime },
  async () => {
    const result = await build(
      `import hasOwn from 'hasown'; import { unused } from 'never'; export const answer = hasOwn({a:1},'a'); if(false) unused();`,
      {
        packages: ['hasown'],
        unreachable: {
          never: { exports: ['unused'], reason: 'disabled feature' },
        },
      },
    )
    const code = result.output.find(item => item.type === 'chunk').code
    const executed = await import(
      'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
    )
    assert.equal(executed.answer, true)
    const report = JSON.parse(
      result.output.find(item => item.fileName === 'vowen-reachability.json')
        .source,
    )
    assert.equal(report.replacements[0].source, 'hasown')
    assert.equal(report.unreachable[0].removed, true)
  },
)
test(
  'Rolldown rejects a supposedly unreachable stub that survives tree shaking',
  { skip: !runtime },
  async () => {
    await assert.rejects(
      build(`import { needed } from 'never'; needed();`, {
        unreachable: {
          never: { exports: ['needed'], reason: 'should be absent' },
        },
      }),
      /unreachable assertion failed/,
    )
  },
)
test(
  'Rolldown respects explicit package subpaths and rejects unexported paths',
  { skip: !runtime },
  async () => {
    const result = await build(
      `import flatten from 'array-flatten/array-flatten'; console.log(flatten([1,[2]]));`,
      { packages: ['array-flatten'] },
    )
    assert.ok(result.output.some(item => item.type === 'chunk'))
    await assert.rejects(
      build(`import x from 'hasown/nonexistent'; console.log(x);`, {
        packages: ['hasown'],
      }),
      /Missing replacement target/,
    )
  },
)

function pluginContext() {
  const emitted: Array<{ type: string; fileName: string; source: string }> = []
  return {
    emitted,
    emitFile(asset: { type: string; fileName: string; source: string }) {
      emitted.push(asset)
    },
    error(message: string): never {
      throw new Error(message)
    },
  }
}

test('buildReport emits schemaVersion 1 chunk and module metrics', () => {
  const ctx = pluginContext()
  const defaultPlugin = buildReport()
  assert.equal(defaultPlugin.name, 'vowen-build-report')
  defaultPlugin.generateBundle.call(
    ctx,
    {},
    {
      'asset.txt': { type: 'asset', fileName: 'asset.txt', source: 'ignored' },
      'entry.js': {
        type: 'chunk',
        fileName: 'entry.js',
        code: 'export const x = 1\n',
        imports: ['./dep.js'],
        dynamicImports: ['./lazy.js'],
        modules: {
          '/src/a.js': {
            renderedLength: 12,
            renderedExports: ['x'],
            removedExports: ['y'],
          },
          '/src/b.js': { renderedLength: 0 },
        },
      },
    },
  )
  assert.equal(ctx.emitted.length, 1)
  assert.equal(ctx.emitted[0].fileName, 'vowen-build-report.json')
  const parsed = JSON.parse(ctx.emitted[0].source)
  assert.equal(parsed.schemaVersion, 1)
  assert.equal(parsed.chunks.length, 1)
  assert.equal(
    parsed.chunks[0].bytes,
    Buffer.byteLength('export const x = 1\n'),
  )
  assert.deepEqual(parsed.chunks[0].modules[1], {
    id: '/src/b.js',
    renderedBytes: 0,
    renderedExports: [],
    removedExports: [],
  })

  const customCtx = pluginContext()
  buildReport({ fileName: 'custom-report.json' }).generateBundle.call(
    customCtx,
    {},
    {},
  )
  assert.equal(customCtx.emitted[0].fileName, 'custom-report.json')
  assert.deepEqual(JSON.parse(customCtx.emitted[0].source), {
    schemaVersion: 1,
    chunks: [],
  })
})

test('exactAlias matches exact specifiers and rejects invalid aliases', () => {
  assert.throws(
    () => exactAlias({ '': '/abs/path.js' }),
    /Aliases need a nonempty import and an absolute target/,
  )
  assert.throws(
    () => exactAlias({ pkg: 'relative/path.js' }),
    /Aliases need a nonempty import and an absolute target/,
  )

  const target = path.resolve('/tmp/exact-target.mjs')
  const plugin = exactAlias({ pkg: target })
  assert.equal(plugin.name, 'vowen-exact-alias')
  assert.equal(plugin.resolveId('pkg'), target)
  assert.equal(plugin.resolveId('pkg/subpath'), null)
  assert.equal(plugin.resolveId('other'), null)
})

test('outputPolicy validates budgets and enforces chunk, byte, and import policies', () => {
  for (const bad of [
    { maxBytes: -1 },
    { maxBytes: 1.5 },
    { maxChunks: -1 },
    { maxChunks: Number.NaN },
  ]) {
    assert.throws(() => outputPolicy(bad), /Invalid max/)
  }

  const ctx = pluginContext()
  const passBundle = {
    'logo.svg': { type: 'asset', fileName: 'logo.svg', source: '<svg/>' },
    'a.js': {
      type: 'chunk',
      fileName: 'a.js',
      code: 'abc',
      imports: ['ok'],
      dynamicImports: [],
    },
  }
  outputPolicy().generateBundle.call(ctx, {}, passBundle)
  outputPolicy({
    maxBytes: 3,
    maxChunks: 1,
    forbidImports: ['fs'],
  }).generateBundle.call(ctx, {}, passBundle)

  assert.throws(
    () =>
      outputPolicy({ maxChunks: 1 }).generateBundle.call(
        ctx,
        {},
        {
          'a.js': { type: 'chunk', code: 'a', imports: [], dynamicImports: [] },
          'b.js': { type: 'chunk', code: 'b', imports: [], dynamicImports: [] },
        },
      ),
    /Chunk budget exceeded: 2 > 1/,
  )
  assert.throws(
    () =>
      outputPolicy({ maxBytes: 2 }).generateBundle.call(ctx, {}, passBundle),
    /JavaScript byte budget exceeded: 3 > 2/,
  )
  assert.throws(
    () =>
      outputPolicy({ forbidImports: ['node:fs'] }).generateBundle.call(
        ctx,
        {},
        {
          'a.js': {
            type: 'chunk',
            code: 'a',
            imports: [],
            dynamicImports: ['node:fs'],
          },
        },
      ),
    /Forbidden emitted import: node:fs/,
  )
})

test('sourceOverride verifies upstream SHA-256 digests and replaces matching files', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rolldown-override-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'upstream.mjs')
  const original = 'export const value = 1\n'
  writeFileSync(file, original)
  const sha256 = createHash('sha256').update(original).digest('hex')

  for (const invalid of [
    { 'relative.mjs': { sha256, code: '', reason: 'r' } },
    { [file]: { sha256: 'bad', code: '', reason: 'r' } },
    { [file]: { sha256, code: 123, reason: 'r' } },
    { [file]: { sha256, code: '', reason: '' } },
  ]) {
    assert.throws(
      () => sourceOverride(invalid as never),
      /Overrides need an absolute file, SHA-256, code, and reason/,
    )
  }

  const ctx = pluginContext()
  const plugin = sourceOverride({
    [file]: { sha256, code: 'export const value = 2\n', reason: 'fix bug' },
  })
  assert.equal(plugin.name, 'vowen-source-override')
  assert.equal(plugin.load.call(ctx, path.join(dir, 'other.mjs')), null)
  assert.deepEqual(plugin.load.call(ctx, file), {
    code: 'export const value = 2\n',
    moduleSideEffects: true,
  })

  const purePlugin = sourceOverride({
    [file]: {
      sha256,
      code: 'export const value = 3\n',
      reason: 'pure',
      sideEffects: false,
    },
  })
  assert.deepEqual(purePlugin.load.call(ctx, file), {
    code: 'export const value = 3\n',
    moduleSideEffects: false,
  })

  writeFileSync(file, 'export const value = 999\n')
  assert.throws(
    () => plugin.load.call(ctx, file),
    /Source override needs review after upstream change/,
  )
})

test('unreachableModules generates stubs, validates exports, and fails if stubs survive', async () => {
  for (const invalid of [
    { '': { reason: 'r', exports: ['a'] } },
    { mod: { reason: '', exports: ['a'] } },
    { mod: { reason: 'r', exports: [] } },
    { mod: { reason: 'r', exports: 'a' } },
  ]) {
    assert.throws(
      () => unreachableModules(invalid as never),
      /Each unreachable module needs a reason and nonempty exports/,
    )
  }
  for (const badExports of [['a', 'a'], ['not-valid'], ['123']]) {
    assert.throws(
      () => unreachableModules({ mod: { reason: 'r', exports: badExports } }),
      /Invalid or duplicate stub export/,
    )
  }

  const plugin = unreachableModules({
    dead: { reason: 'unused', exports: ['default', 'helper'] },
  })
  assert.equal(plugin.name, 'vowen-unreachable')
  assert.equal(plugin.resolveId('other'), null)
  const resolved = plugin.resolveId('dead')
  assert.deepEqual(resolved, {
    id: '\0vowen-unreachable-assertion:dead',
    moduleSideEffects: false,
  })
  assert.equal(plugin.load('normal-id'), null)
  assert.equal(plugin.load('\0vowen-unreachable-assertion:missing'), null)
  const stub = plugin.load(resolved!.id)!
  assert.match(stub, /export \{stub0 as default\}/)
  assert.match(stub, /export \{stub1 as helper\}/)

  const ctx = pluginContext()
  plugin.generateBundle.call(
    ctx,
    {},
    {
      'asset.txt': { type: 'asset', fileName: 'asset.txt', source: '' },
      'ok.js': {
        type: 'chunk',
        modules: {
          [resolved!.id]: { renderedLength: 0 },
          '/src/main.js': { renderedLength: 10 },
        },
      },
    },
  )
  assert.throws(
    () =>
      plugin.generateBundle.call(
        ctx,
        {},
        {
          'bad.js': {
            type: 'chunk',
            modules: { [resolved!.id]: { renderedLength: 25 } },
          },
        },
      ),
    /Unreachable assertion failed: dead/,
  )

  const bundle = await bundleWithRolldown({
    input: 'fixture:entry',
    plugins: [
      {
        name: 'fixture',
        resolveId: id => (id === 'fixture:entry' ? id : null),
        load: id =>
          id === 'fixture:entry'
            ? `import { helper } from 'dead'; export const ok = 1; if (false) helper();`
            : null,
      },
      plugin,
      buildReport(),
      outputPolicy({ maxChunks: 1, maxBytes: 10_000 }),
    ],
  })
  try {
    const out = await bundle.generate({ format: 'esm' })
    assert.ok(
      out.output.some(item => item.fileName === 'vowen-build-report.json'),
    )
  } finally {
    await bundle.close()
  }
})
