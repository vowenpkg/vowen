import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { findUpPackageJson } from '../../../../.vowen/scripts/packages/find.mts'
import { normalizePath } from '../../../../.vowen/scripts/paths/normalize.mts'

function makeMeta(filePath: string): ImportMeta {
  return { url: pathToFileURL(filePath).href } as ImportMeta
}

test('findUpPackageJson finds package.json in the same or ancestor directory by default', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-find-pkg-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const rootPkg = path.join(dir, 'package.json')
  writeFileSync(rootPkg, '{"name":"root"}\n', 'utf8')

  const nestedDir = path.join(dir, 'a', 'b')
  mkdirSync(nestedDir, { recursive: true })
  const nestedScript = path.join(nestedDir, 'entry.mts')

  assert.equal(
    findUpPackageJson(makeMeta(nestedScript)),
    normalizePath(rootPkg),
  )

  const localPkg = path.join(nestedDir, 'package.json')
  writeFileSync(localPkg, '{"name":"nested"}\n', 'utf8')
  assert.equal(
    findUpPackageJson(makeMeta(nestedScript)),
    normalizePath(localPkg),
  )
})

test('findUpPackageJson respects custom names order within the nearest directory', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-find-names-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const outerFirst = path.join(dir, 'first.json')
  writeFileSync(outerFirst, '{}\n', 'utf8')

  const innerDir = path.join(dir, 'inner')
  mkdirSync(innerDir, { recursive: true })
  const innerSecond = path.join(innerDir, 'second.json')
  writeFileSync(innerSecond, '{}\n', 'utf8')

  const scriptPath = path.join(innerDir, 'run.mts')
  assert.equal(
    findUpPackageJson(makeMeta(scriptPath), {
      names: ['first.json', 'second.json'],
    }),
    normalizePath(innerSecond),
  )

  const innerFirst = path.join(innerDir, 'first.json')
  writeFileSync(innerFirst, '{}\n', 'utf8')
  assert.equal(
    findUpPackageJson(makeMeta(scriptPath), {
      names: ['first.json', 'second.json'],
    }),
    normalizePath(innerFirst),
  )
})

test('findUpPackageJson checks stopAt directory before stopping and throws beyond stopAt', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-find-stop-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const aboveStopPkg = path.join(dir, 'package.json')
  writeFileSync(aboveStopPkg, '{"name":"above"}\n', 'utf8')

  const stopDir = path.join(dir, 'boundary')
  const leafDir = path.join(stopDir, 'leaf')
  mkdirSync(leafDir, { recursive: true })
  const scriptPath = path.join(leafDir, 'tool.mts')

  assert.throws(
    () =>
      findUpPackageJson(makeMeta(scriptPath), {
        names: ['marker.json', 'package.json'],
        stopAt: stopDir,
      }),
    error => {
      assert.ok(error instanceof Error)
      assert.match(
        error.message,
        new RegExp(
          `findUpPackageJson: no marker\\.json / package\\.json found between .*tool\\.mts and ${stopDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
        ),
      )
      return true
    },
  )

  const stopPkg = path.join(stopDir, 'package.json')
  writeFileSync(stopPkg, '{"name":"stop"}\n', 'utf8')
  assert.equal(
    findUpPackageJson(makeMeta(scriptPath), {
      stopAt: path.relative(process.cwd(), stopDir),
    }),
    normalizePath(stopPkg),
  )
})

test('findUpPackageJson walks to filesystem root when stopAt is omitted and throws', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-find-root-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const missingMarker = '__vowen_nonexistent_package_marker_b471__.json'
  const scriptPath = path.join(dir, 'index.mts')

  assert.throws(
    () =>
      findUpPackageJson(makeMeta(scriptPath), {
        names: [missingMarker],
      }),
    error => {
      assert.ok(error instanceof Error)
      assert.equal(
        error.message,
        `findUpPackageJson: no ${missingMarker} found between ${scriptPath} and filesystem root`,
      )
      return true
    },
  )
})
