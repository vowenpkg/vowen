import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as PkgScriptTargetModule from '../../../../../../template/base/universal/.git-hooks/_shared/pkg-script-target.mts'

const TARGET_MODULE_PATH = path.resolve(
  process.cwd(),
  'template/base/universal/.git-hooks/_shared/pkg-script-target.mts',
)
const TARGET_MODULE_URL = pathToFileURL(TARGET_MODULE_PATH).href

function withTempCwd(t: test.TestContext): string {
  const prevCwd = process.cwd()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pkg-script-target-'))
  t.after(() => {
    process.chdir(prevCwd)
    rmSync(dir, { recursive: true, force: true })
  })
  process.chdir(dir)
  return dir
}

const prevArgvAtLoad = process.argv
const prevWriteAtLoad = process.stdout.write.bind(process.stdout)
const loadTempDir = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-pkg-script-target-entry-'),
)
const loadPrevCwd = process.cwd()
let entryOutput = ''
let pkgScriptTarget: typeof PkgScriptTargetModule
try {
  process.chdir(loadTempDir)
  writeFileSync(
    path.join(loadTempDir, 'package.json'),
    JSON.stringify({ scripts: { boot: 'node scripts/boot.mts' } }),
  )
  process.stdout.write = ((chunk: string | Uint8Array): boolean => {
    entryOutput +=
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString()
    return true
  }) as typeof process.stdout.write
  process.argv = ['node', TARGET_MODULE_PATH, 'boot']
  pkgScriptTarget = (await import(
    TARGET_MODULE_URL
  )) as typeof PkgScriptTargetModule
} finally {
  process.argv = prevArgvAtLoad
  process.stdout.write = prevWriteAtLoad
  process.chdir(loadPrevCwd)
  rmSync(loadTempDir, { recursive: true, force: true })
}

test('entry guard invokes main when loaded as main module', () => {
  assert.equal(entryOutput, 'scripts/boot.mts')
})

test('resolveNodeScriptTarget accepts plain node <path> and rejects everything else', () => {
  assert.equal(pkgScriptTarget.resolveNodeScriptTarget(undefined), undefined)
  assert.equal(pkgScriptTarget.resolveNodeScriptTarget(null), undefined)
  assert.equal(pkgScriptTarget.resolveNodeScriptTarget(42), undefined)
  assert.equal(pkgScriptTarget.resolveNodeScriptTarget({}), undefined)
  assert.equal(pkgScriptTarget.resolveNodeScriptTarget(''), undefined)
  assert.equal(pkgScriptTarget.resolveNodeScriptTarget('node'), undefined)
  assert.equal(pkgScriptTarget.resolveNodeScriptTarget('bun test'), undefined)
  assert.equal(
    pkgScriptTarget.resolveNodeScriptTarget('node --test a.mts'),
    undefined,
  )
  assert.equal(
    pkgScriptTarget.resolveNodeScriptTarget('  node   scripts/lint.mjs  '),
    'scripts/lint.mjs',
  )
})

test('readPackageScriptTarget handles missing, malformed, and valid package.json', t => {
  const dir = withTempCwd(t)

  assert.equal(pkgScriptTarget.readPackageScriptTarget('lint'), undefined)

  writeFileSync(path.join(dir, 'package.json'), '{not json')
  assert.equal(pkgScriptTarget.readPackageScriptTarget('lint'), undefined)

  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x' }))
  assert.equal(pkgScriptTarget.readPackageScriptTarget('lint'), undefined)

  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ scripts: 'not-an-object' }),
  )
  assert.equal(pkgScriptTarget.readPackageScriptTarget('lint'), undefined)

  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      scripts: {
        lint: 'node scripts/lint.mjs',
        test: 'node --test test/*.test.mts',
      },
    }),
  )
  assert.equal(
    pkgScriptTarget.readPackageScriptTarget('lint'),
    'scripts/lint.mjs',
  )
  assert.equal(pkgScriptTarget.readPackageScriptTarget('test'), undefined)
  assert.equal(pkgScriptTarget.readPackageScriptTarget('missing'), undefined)
})

test('main writes resolved script target to stdout and ignores missing or non-node scripts', t => {
  const dir = withTempCwd(t)
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      scripts: {
        check: 'node scripts/check.mts',
        other: 'oxlint',
      },
    }),
  )

  const prevArgv = process.argv
  const prevWrite = process.stdout.write.bind(process.stdout)
  let output = ''
  process.stdout.write = ((chunk: string | Uint8Array): boolean => {
    output += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString()
    return true
  }) as typeof process.stdout.write

  t.after(() => {
    process.argv = prevArgv
    process.stdout.write = prevWrite
  })

  process.argv = ['node', 'script']
  pkgScriptTarget.main()
  assert.equal(output, '')

  process.argv = ['node', 'script', 'other']
  pkgScriptTarget.main()
  assert.equal(output, '')

  process.argv = ['node', 'script', 'check']
  pkgScriptTarget.main()
  assert.equal(output, 'scripts/check.mts')
})
