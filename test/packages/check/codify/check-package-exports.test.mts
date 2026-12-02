import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkPackageManifest,
  checkWorkspacePackageExports,
  runCheckPackageExportsCli,
} from '../../../../packages/check/codify/check-package-exports.mts'

test('checkWorkspacePackageExports catches missing files, broken/unshipped exports, and omitted code dirs', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pkg-exports-'))
  try {
    assert.equal(checkWorkspacePackageExports(root).checkedPackages, 0)
    assert.deepEqual(checkPackageManifest(root, root), [])

    // Private package is skipped
    const privDir = path.join(root, 'packages/priv')
    mkdirSync(privDir, { recursive: true })
    writeFileSync(
      path.join(privDir, 'package.json'),
      JSON.stringify({ name: 'priv', private: true, files: ['missing'] }),
    )
    assert.deepEqual(checkPackageManifest(privDir, root), [])

    // Clean publishable package
    const okDir = path.join(root, 'packages/good')
    mkdirSync(path.join(okDir, 'sub'), { recursive: true })
    mkdirSync(path.join(okDir, 'empty-dir'), { recursive: true })
    writeFileSync(path.join(okDir, 'index.mts'), 'export const a = 1\n')
    writeFileSync(path.join(okDir, 'sub/helper.mts'), 'export const b = 2\n')
    writeFileSync(
      path.join(okDir, 'package.json'),
      JSON.stringify({
        name: '@vowen/good',
        files: ['index.mts', 'sub'],
        exports: {
          '.': './index.mts',
          './sub': { import: './sub/helper.mts' },
          './glob/*': './sub/*',
        },
      }),
    )
    const strExpDir = path.join(root, 'packages/strexp')
    mkdirSync(strExpDir, { recursive: true })
    writeFileSync(path.join(strExpDir, 'index.mts'), 'export {}\n')
    writeFileSync(
      path.join(strExpDir, 'package.json'),
      JSON.stringify({
        name: '@vowen/strexp',
        files: ['index.mts'],
        exports: './index.mts',
      }),
    )
    assert.deepEqual(checkPackageManifest(strExpDir, root), [])
    assert.equal(checkWorkspacePackageExports(root).ok, true)
    assert.equal(runCheckPackageExportsCli([], root), 0)
    assert.equal(runCheckPackageExportsCli(['--json'], root), 0)

    // Dist-only package skips src/ dir check and supports dev-only "source" condition + "./package.json"
    const distDir = path.join(root, 'packages/bundled')
    mkdirSync(path.join(distDir, 'dist'), { recursive: true })
    mkdirSync(path.join(distDir, 'src'), { recursive: true })
    writeFileSync(path.join(distDir, 'dist/index.cjs'), 'exports.x = 1\n')
    writeFileSync(
      path.join(distDir, 'dist/index.d.cts'),
      'export declare const x: number\n',
    )
    writeFileSync(path.join(distDir, 'src/index.mts'), 'export const x = 1\n')
    writeFileSync(
      path.join(distDir, 'package.json'),
      JSON.stringify({
        name: '@vowen/bundled',
        files: ['dist'],
        exports: {
          '.': {
            types: './dist/index.d.cts',
            source: './src/index.mts',
            default: './dist/index.cjs',
          },
          './package.json': './package.json',
        },
      }),
    )
    assert.deepEqual(checkPackageManifest(distDir, root), [])

    // Broken publishable package triggers all 4 violation rules
    const badDir = path.join(root, 'packages/bad')
    mkdirSync(path.join(badDir, 'forgotten/nested'), { recursive: true })
    mkdirSync(path.join(badDir, 'unshipped-exp'), { recursive: true })
    mkdirSync(path.join(badDir, 'test'), { recursive: true })
    writeFileSync(path.join(badDir, 'index.mts'), 'export {}\n')
    writeFileSync(path.join(badDir, 'forgotten/nested/mod.mts'), 'export {}\n')
    writeFileSync(path.join(badDir, 'unshipped-exp/entry.mts'), 'export {}\n')
    writeFileSync(path.join(badDir, 'test/a.mts'), 'export {}\n')
    writeFileSync(
      path.join(badDir, 'package.json'),
      JSON.stringify({
        files: ['index.mts', 'does-not-exist'],
        exports: {
          '.': './index.mts',
          './missing': './nope.mts',
          './unshipped': './unshipped-exp/entry.mts',
        },
      }),
    )
    // Non-directory file under packages/ is ignored
    writeFileSync(path.join(root, 'packages/README.md'), '# Packages\n')

    const summary = checkWorkspacePackageExports(root)
    assert.equal(summary.ok, false)
    assert.deepEqual(
      summary.violations.map(v => v.rule),
      [
        'missing-files-entry',
        'missing-export-target',
        'unshipped-export-target',
        'unshipped-code-dir',
        'unshipped-code-dir',
      ],
    )
    assert.equal(runCheckPackageExportsCli([], root), 1)

    // Bad export key missing dot + types not first in conditional export
    const structDir = path.join(root, 'packages/struct')
    mkdirSync(structDir, { recursive: true })
    writeFileSync(path.join(structDir, 'index.mts'), 'export {}\n')
    writeFileSync(path.join(structDir, 'index.d.mts'), 'export {}\n')
    writeFileSync(
      path.join(structDir, 'package.json'),
      JSON.stringify({
        files: ['index.mts', 'index.d.mts'],
        exports: {
          '.': { import: './index.mts', types: './index.d.mts' },
          sub: './index.mts',
        },
      }),
    )
    assert.deepEqual(
      checkPackageManifest(structDir, root).map(v => v.rule),
      ['export-types-not-first', 'export-key-missing-dot'],
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('check-package-exports CLI executes via --describe', () => {
  const res = spawnSync(
    process.execPath,
    ['packages/check/codify/check-package-exports.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0)
  assert.match(res.stdout, /package\.json/)
})

test('checkPackageManifest rejects hyphenated export subpaths and allows single-word or nested paths', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pkg-hyphen-'))
  try {
    const pkgDir = path.join(root, 'packages', 'demo')
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(path.join(pkgDir, 'index.mts'), 'export {}\n')
    writeFileSync(path.join(pkgDir, 'metadata.mts'), 'export {}\n')
    writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({
        name: '@vowen/demo',
        files: ['index.mts', 'metadata.mts'],
        exports: {
          '.': './index.mts',
          './package-metadata': './metadata.mts',
          './package.json': './package.json',
        },
      }),
    )
    const bad = checkPackageManifest(pkgDir, root)
    assert.deepEqual(
      bad.map(v => v.rule),
      ['export-key-has-hyphen'],
    )

    writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({
        name: '@vowen/demo',
        files: ['index.mts', 'metadata.mts'],
        exports: {
          '.': './index.mts',
          './metadata': './metadata.mts',
          './package/metadata': './metadata.mts',
          './package.json': './package.json',
        },
      }),
    )
    assert.deepEqual(checkPackageManifest(pkgDir, root), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
