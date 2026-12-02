import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  createCollisionDetectorPlugin,
  createPrebundleRenamePlugin,
  findFactoryCollisions,
  renameFactorySuffixes,
  toRealPath,
} from '../../../../../../../../template/base/conditional/bundles-vendored-deps/.config/vowen/rolldown/factory-collision.mts'

test('toRealPath collapses symlinks and passes missing paths through', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fc-realpath-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const target = path.join(dir, 'real.js')
  const link = path.join(dir, 'link.js')
  writeFileSync(target, 'export const ok = true\n')
  symlinkSync(target, link)

  assert.equal(toRealPath(link), realpathSync(target))
  const missing = path.join(dir, 'missing.js')
  assert.equal(toRealPath(missing), missing)
})

test('renameFactorySuffixes rewrites $-suffixed factories deterministically without collisions', () => {
  const input = [
    'var require_lib_v1 = () => 1;',
    'var require_lib_v1_ = () => 2;',
    'var require_lib$1 = __commonJS(() => 3);',
    'var require_other$2 = __commonJS(() => require_lib$1());',
    'export default require_lib$1();',
  ].join('\n')

  const output = renameFactorySuffixes(input)
  assert.ok(!output.includes('require_lib$1'))
  assert.ok(!output.includes('require_other$2'))
  assert.ok(output.includes('var require_lib_v1__ = __commonJS(() => 3);'))
  assert.ok(
    output.includes(
      'var require_other_v2 = __commonJS(() => require_lib_v1__());',
    ),
  )
  assert.ok(output.includes('export default require_lib_v1__();'))
})

test('createPrebundleRenamePlugin rewrites matching files and realpath-normalizes resolved ids', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fc-plugin-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const distDir = path.join(dir, 'node_modules', 'pkg', 'dist')
  mkdirSync(distDir, { recursive: true })
  const prebundle = path.join(distDir, 'index.js')
  const cleanPrebundle = path.join(distDir, 'clean.js')
  const symlinkPrebundle = path.join(dir, 'alias.js')
  writeFileSync(
    prebundle,
    'var require_foo$4 = () => 1;\nexport default require_foo$4();\n',
  )
  writeFileSync(cleanPrebundle, 'export default 42;\n')
  symlinkSync(prebundle, symlinkPrebundle)

  const plugin = createPrebundleRenamePlugin({
    // Match the temp package dist directory across POSIX and Windows separators.
    prebundlePattern: /[/\\]node_modules[/\\]pkg[/\\]dist[/\\].*\.js$/,
  })

  const loadHook = plugin.load as (
    this: unknown,
    id: string,
  ) => { code: string } | undefined

  assert.equal(loadHook.call({}, path.join(dir, 'src', 'app.js')), undefined)
  assert.equal(loadHook.call({}, path.join(distDir, 'missing.js')), undefined)
  assert.equal(loadHook.call({}, cleanPrebundle), undefined)
  const loaded = loadHook.call({}, `${prebundle}?query=1`)
  assert.ok(loaded)
  assert.ok(loaded.code.includes('var require_foo_v4 = () => 1;'))
  assert.ok(loaded.code.includes('export default require_foo_v4();'))

  type Resolved = { id: string; external?: boolean } | null
  const resolveHook = plugin.resolveId as (
    this: {
      resolve: (
        source: string,
        importer: string | undefined,
        opts: object,
      ) => Promise<Resolved>
    },
    source: string,
    importer: string | undefined,
    options: object,
  ) => Promise<Resolved | undefined>

  const makeCtx = (resolved: Resolved) => ({
    async resolve(
      _source: string,
      _importer: string | undefined,
      opts: { skipSelf?: boolean },
    ) {
      assert.equal(opts.skipSelf, true)
      return resolved
    },
  })

  assert.equal(
    await resolveHook.call(makeCtx(null), 'missing', undefined, {}),
    undefined,
  )
  assert.deepEqual(
    await resolveHook.call(
      makeCtx({ id: 'node:fs', external: true }),
      'node:fs',
      undefined,
      {},
    ),
    { id: 'node:fs', external: true },
  )
  assert.deepEqual(
    await resolveHook.call(
      makeCtx({ id: '\0virtual' }),
      '\0virtual',
      undefined,
      {},
    ),
    { id: '\0virtual' },
  )
  const realPrebundle = realpathSync(prebundle)
  assert.deepEqual(
    await resolveHook.call(
      makeCtx({ id: realPrebundle }),
      realPrebundle,
      undefined,
      {},
    ),
    { id: realPrebundle },
  )
  assert.deepEqual(
    await resolveHook.call(
      makeCtx({ id: symlinkPrebundle }),
      symlinkPrebundle,
      undefined,
      {},
    ),
    { id: realPrebundle },
  )

  const noRealpath = createPrebundleRenamePlugin({
    // Match any .js file in the opt-out test case.
    prebundlePattern: /\.js$/,
    realpathIds: false,
  })
  assert.equal(noRealpath.resolveId, undefined)
})

test('findFactoryCollisions detects same-scope duplicate var require_* and ignores safe patterns', () => {
  assert.deepEqual(
    findFactoryCollisions('var require_a = 1;\nvar b = 2;\n'),
    [],
  )
  assert.deepEqual(
    findFactoryCollisions('var require_a = 1;\nvar require_a = (;\n'),
    [],
  )

  const safeCode = [
    'var require_unique = () => 1;',
    'var require_uninit;',
    'var { require_destructured } = { require_destructured: 1 };',
    'var other = 1;',
    'function one() { var require_scoped = () => 1; return require_scoped(); }',
    'const two = () => { var require_scoped = () => 2; return require_scoped(); };',
    'class Demo { static { var require_scoped = () => 3; void require_scoped; } }',
    'void [require_unique, require_uninit, require_destructured, other, one, two, Demo];',
  ].join('\n')
  assert.deepEqual(findFactoryCollisions(safeCode), [])

  const collidingCode = [
    'var require_dup = () => 1;',
    'var require_other = () => 2;',
    'var require_dup = () => 3;',
    'var require_dup = () => 4;',
  ].join('\n')
  assert.deepEqual(findFactoryCollisions(collidingCode), [
    { line: 3, name: 'require_dup' },
    { line: 4, name: 'require_dup' },
  ])
})

test('createCollisionDetectorPlugin passes clean bundles and throws on colliding chunks', () => {
  const plugin = createCollisionDetectorPlugin()
  const generateBundle = plugin.generateBundle as (
    options: object,
    bundle: Record<string, { type: string; code?: string } | undefined>,
  ) => void

  assert.doesNotThrow(() =>
    generateBundle(
      {},
      {
        'asset.txt': { type: 'asset' },
        missing: undefined,
        'clean.js': { type: 'chunk', code: 'var require_ok = () => 1;\n' },
      },
    ),
  )

  assert.throws(
    () =>
      generateBundle(
        {},
        {
          'bad.js': {
            type: 'chunk',
            code: 'var require_hit = () => 1;\nvar require_hit = () => 2;\n',
          },
        },
      ),
    /factory-collision-detector: duplicate CJS factory declarations[\s\S]*bad\.js: var require_hit redeclared at line 2/,
  )
})
