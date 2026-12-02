import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import {
  resolveConditionalTarget,
  resolveExportSubpath,
  resolvePackageFallback,
} from '../../../scripts/testing/node-modules-source-fallback.mts'

const hookUrl = new URL(
  '../../../scripts/testing/node-modules-source-fallback.mts',
  import.meta.url,
).href

test('resolveExportSubpath extracts package export keys and ignores non-package specifiers', () => {
  assert.equal(resolveExportSubpath('eventsource'), '.')
  assert.equal(resolveExportSubpath('wildpkg/foo/bar'), './foo/bar')
  assert.equal(resolveExportSubpath('@scope/pkg'), '.')
  assert.equal(resolveExportSubpath('@scope/pkg/sub/entry'), './sub/entry')
  assert.equal(resolveExportSubpath('./relative.ts'), undefined)
  assert.equal(resolveExportSubpath('../parent.ts'), undefined)
  assert.equal(resolveExportSubpath('/abs/path.ts'), undefined)
  assert.equal(resolveExportSubpath('#internal'), undefined)
  assert.equal(resolveExportSubpath('@scope-only'), undefined)
})

test('resolveConditionalTarget respects package.json condition order, arrays, and skips TS targets', () => {
  const esmConditions = new Set(['node', 'import', 'default'])
  const cjsConditions = new Set(['node', 'require', 'default'])

  assert.equal(
    resolveConditionalTarget(
      {
        source: './src/index.ts',
        require: './dist/index.cjs',
        import: './dist/index.mjs',
      },
      cjsConditions,
    ),
    './dist/index.cjs',
  )
  assert.equal(
    resolveConditionalTarget(
      {
        source: './src/index.ts',
        require: './dist/index.cjs',
        import: './dist/index.mjs',
      },
      esmConditions,
    ),
    './dist/index.mjs',
  )
  assert.equal(
    resolveConditionalTarget(
      ['./src/only-ts.mts', { import: './dist/fallback.js' }],
      esmConditions,
    ),
    './dist/fallback.js',
  )
  assert.equal(
    resolveConditionalTarget({ source: './src/index.ts' }, esmConditions),
    undefined,
  )
})

test('resolvePackageFallback handles exact, wildcard pattern, root-object, and main/module fallbacks', () => {
  const wildcardPkg = {
    exports: {
      './*': { source: './src/*.ts', import: './dist/generic/*.js' },
      './features/*': {
        source: './src/features/*.ts',
        import: './dist/features/*.js',
      },
      './features/*.json': {
        source: './src/features/*.ts',
        import: './dist/json/*.cjs',
      },
    },
  }
  assert.equal(
    resolvePackageFallback(wildcardPkg, './foo', ['node', 'import', 'source']),
    './dist/generic/foo.js',
  )
  assert.equal(
    resolvePackageFallback(wildcardPkg, './features/a', [
      'node',
      'import',
      'source',
    ]),
    './dist/features/a.js',
  )
  assert.equal(
    resolvePackageFallback(wildcardPkg, './features/a.json', [
      'node',
      'import',
      'source',
    ]),
    './dist/json/a.cjs',
  )

  const rootConditionPkg = {
    exports: {
      source: './src/index.ts',
      default: './dist/index.js',
    },
  }
  assert.equal(
    resolvePackageFallback(rootConditionPkg, '.', ['node', 'import', 'source']),
    './dist/index.js',
  )
  assert.equal(
    resolvePackageFallback(rootConditionPkg, './sub', [
      'node',
      'import',
      'source',
    ]),
    undefined,
  )

  const legacyPkg = {
    main: './dist/index.cjs',
    module: './dist/index.mjs',
  }
  assert.equal(
    resolvePackageFallback(legacyPkg, '.', ['node', 'require', 'source']),
    './dist/index.cjs',
  )
  assert.equal(
    resolvePackageFallback(legacyPkg, '.', ['node', 'import', 'source']),
    './dist/index.mjs',
  )
})

test('source fallback hook resolves wildcard exports, CJS require vs ESM import, and preserves workspace symlinks', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-source-fallback-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  // 1. Third-party package with wildcard exports
  const wildPkg = path.join(root, 'node_modules/wildpkg')
  mkdirSync(path.join(wildPkg, 'src'), { recursive: true })
  mkdirSync(path.join(wildPkg, 'dist'), { recursive: true })
  writeFileSync(
    path.join(wildPkg, 'package.json'),
    JSON.stringify({
      name: 'wildpkg',
      type: 'module',
      exports: {
        './*': {
          source: './src/*.ts',
          import: './dist/*.js',
        },
      },
    }),
  )
  writeFileSync(path.join(wildPkg, 'src/foo.ts'), 'export const x: number = 1\n')
  writeFileSync(path.join(wildPkg, 'dist/foo.js'), 'export const x = 42\n')

  // 2. Third-party dual CJS/ESM package
  const dualPkg = path.join(root, 'node_modules/dualpkg')
  mkdirSync(path.join(dualPkg, 'src'), { recursive: true })
  mkdirSync(path.join(dualPkg, 'dist'), { recursive: true })
  writeFileSync(
    path.join(dualPkg, 'package.json'),
    JSON.stringify({
      name: 'dualpkg',
      exports: {
        '.': {
          source: './src/index.ts',
          require: './dist/index.cjs',
          import: './dist/index.mjs',
        },
      },
    }),
  )
  writeFileSync(
    path.join(dualPkg, 'src/index.ts'),
    'export const y: number = 2\n',
  )
  writeFileSync(
    path.join(dualPkg, 'dist/index.cjs'),
    'module.exports = { y: 99 }\n',
  )
  writeFileSync(path.join(dualPkg, 'dist/index.mjs'), 'export const y = 100\n')

  // 3. Symlinked workspace package pointing outside node_modules (must retain source)
  const wsPkg = path.join(root, 'packages/localpkg')
  mkdirSync(path.join(wsPkg, 'src'), { recursive: true })
  mkdirSync(path.join(wsPkg, 'dist'), { recursive: true })
  writeFileSync(
    path.join(wsPkg, 'package.json'),
    JSON.stringify({
      name: '@local/pkg',
      type: 'module',
      exports: {
        '.': {
          source: './src/index.mts',
          import: './dist/index.mjs',
        },
      },
    }),
  )
  writeFileSync(
    path.join(wsPkg, 'src/index.mts'),
    "export const fromSource: string = 'yes-source'\n",
  )
  writeFileSync(
    path.join(wsPkg, 'dist/index.mjs'),
    "export const fromSource = 'no-dist'\n",
  )
  mkdirSync(path.join(root, 'node_modules/@local'), { recursive: true })
  symlinkSync(wsPkg, path.join(root, 'node_modules/@local/pkg'), 'dir')

  const entry = path.join(root, 'entry.mjs')
  writeFileSync(
    entry,
    [
      "import { createRequire } from 'node:module'",
      "import { x } from 'wildpkg/foo'",
      "import { y as esmY } from 'dualpkg'",
      "import { fromSource } from '@local/pkg'",
      'const req = createRequire(import.meta.url)',
      "process.stdout.write(JSON.stringify({ wild: x, cjs: req('dualpkg').y, esm: esmY, workspace: fromSource }))",
      '',
    ].join('\n'),
  )

  const result = spawnSync(
    process.execPath,
    ['--conditions=source', `--import=${hookUrl}`, entry],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), {
    wild: 42,
    cjs: 99,
    esm: 100,
    workspace: 'yes-source',
  })

  // Also verify file:// URL resolution with query string works
  const queryEntry = path.join(root, 'query-entry.mjs')
  writeFileSync(
    queryEntry,
    `import { x } from ${JSON.stringify(pathToFileURL(path.join(wildPkg, 'dist/foo.js')).href + '?v=1')}; process.stdout.write(String(x))\n`,
  )
  const queryResult = spawnSync(
    process.execPath,
    ['--conditions=source', `--import=${hookUrl}`, queryEntry],
    { encoding: 'utf8' },
  )
  assert.equal(queryResult.status, 0, queryResult.stderr)
  assert.equal(queryResult.stdout, '42')
})
