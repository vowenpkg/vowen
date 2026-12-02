import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  collectResolvedPins,
  findStalePatchKeys,
  findStalePatchKeysInFile,
  formatStalePatchKeysError,
  isValidBareVersion,
  splitVersionedKey,
} from '../../../../.vowen/scripts/update/patched-deps.mts'

test('splitVersionedKey splits unscoped and scoped keys on last @', () => {
  assert.deepEqual(splitVersionedKey('lodash@4.17.21'), {
    name: 'lodash',
    version: '4.17.21',
  })
  assert.deepEqual(splitVersionedKey('@polka/url@1.0.0-next.29'), {
    name: '@polka/url',
    version: '1.0.0-next.29',
  })
  assert.deepEqual(splitVersionedKey('string-width@>=5'), {
    name: 'string-width',
    version: '>=5',
  })
  assert.equal(splitVersionedKey('lodash'), undefined)
  assert.equal(splitVersionedKey('@scope/pkg'), undefined)
  assert.equal(splitVersionedKey('@1.0.0'), undefined)
  assert.equal(splitVersionedKey('foo@'), undefined)
  assert.equal(splitVersionedKey(''), undefined)
})

test('isValidBareVersion accepts exact versions and rejects aliases/ranges', () => {
  assert.equal(isValidBareVersion('1.2.3'), true)
  assert.equal(isValidBareVersion('1.0.0-next.29'), true)
  assert.equal(isValidBareVersion('npm:other@1.2.3'), false)
  assert.equal(isValidBareVersion('catalog:'), false)
  assert.equal(isValidBareVersion('^1.2.3'), false)
  assert.equal(isValidBareVersion('workspace:*'), false)
})

test('collectResolvedPins collects catalog and override bare pins without duplicates', () => {
  const yaml = [
    'catalog:',
    '  foo: 1.0.0',
    '  bar: ^2.0.0',
    '  aliased: npm:other@3.0.0',
    'overrides:',
    '  foo: 1.0.0',
    "  'foo@>=0.9.0': 1.1.0",
    "  'string-width@>=5': catalog:",
    '  missing-cat: catalog:',
    '  baz: 2.3.4',
    '  bad-alias: npm:x@1.0.0',
  ].join('\n')

  const pins = collectResolvedPins(yaml)
  assert.deepEqual(pins.get('foo'), ['1.0.0', '1.1.0'])
  assert.deepEqual(pins.get('baz'), ['2.3.4'])
  assert.equal(pins.has('bar'), false)
  assert.equal(pins.has('aliased'), false)
  assert.equal(pins.has('string-width'), false)
  assert.equal(pins.has('missing-cat'), false)
  assert.equal(pins.has('bad-alias'), false)

  const withCatalogRef = [
    'catalog:',
    '  string-width: 5.1.2',
    'overrides:',
    "  'string-width@>=5': catalog:",
  ].join('\n')
  assert.deepEqual(collectResolvedPins(withCatalogRef).get('string-width'), [
    '5.1.2',
  ])
})

test('findStalePatchKeys returns empty when no patchedDependencies exist', () => {
  assert.deepEqual(findStalePatchKeys('catalog:\n  foo: 1.0.0\n'), [])
})

test('findStalePatchKeys skips unversioned, unpinned, and matching keys, reports stale', () => {
  const yaml = [
    'catalog:',
    '  same: 1.0.0',
    '  bumped: 2.0.0',
    'overrides:',
    "  'multi@>=1': 1.5.0",
    "  'multi@>=2': 2.5.0",
    'patchedDependencies:',
    '  lodash: patches/lodash.patch',
    '  unpinned@1.0.0: patches/unpinned@1.0.0.patch',
    '  same@1.0.0: patches/same@1.0.0.patch',
    '  bumped@1.0.0: patches/bumped@1.0.0.patch',
    '  multi@1.5.0: patches/multi@1.5.0.patch',
  ].join('\n')

  const stale = findStalePatchKeys(yaml)
  assert.deepEqual(stale, [
    {
      name: 'bumped',
      patchFile: 'patches/bumped@1.0.0.patch',
      patchKey: 'bumped@1.0.0',
      patchVersion: '1.0.0',
      pinnedVersions: ['2.0.0'],
    },
    {
      name: 'multi',
      patchFile: 'patches/multi@1.5.0.patch',
      patchKey: 'multi@1.5.0',
      patchVersion: '1.5.0',
      pinnedVersions: ['1.5.0', '2.5.0'],
    },
  ])
})

test('findStalePatchKeysInFile handles missing and existing workspace files', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-patched-deps-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const missingPath = path.join(dir, 'missing-workspace.yaml')
  assert.deepEqual(findStalePatchKeysInFile(missingPath), [])

  const wsPath = path.join(dir, 'pnpm-workspace.yaml')
  writeFileSync(
    wsPath,
    [
      'catalog:',
      '  pkg: 2.0.0',
      'patchedDependencies:',
      '  pkg@1.0.0: patches/pkg@1.0.0.patch',
    ].join('\n'),
  )
  const stale = findStalePatchKeysInFile(wsPath)
  assert.equal(stale.length, 1)
  assert.equal(stale[0]?.patchKey, 'pkg@1.0.0')
})

test('formatStalePatchKeysError renders readable report for stale patch keys', () => {
  const report = formatStalePatchKeysError([
    {
      name: 'pkg',
      patchFile: 'patches/pkg@1.0.0.patch',
      patchKey: 'pkg@1.0.0',
      patchVersion: '1.0.0',
      pinnedVersions: ['2.0.0', '2.1.0'],
    },
  ])
  assert.match(report, /1 patchedDependencies key\(s\) went stale/)
  assert.match(report, /Where: pnpm-workspace\.yaml/)
  assert.match(
    report,
    /Saw: 'pkg@1\.0\.0' \(patches\/pkg@1\.0\.0\.patch\) while 'pkg' is now pinned to 2\.0\.0, 2\.1\.0/,
  )
  assert.match(report, /Fix: re-key each patch/)
})
