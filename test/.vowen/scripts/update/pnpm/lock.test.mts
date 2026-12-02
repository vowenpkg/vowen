import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  inspectPnpmLock,
  readPnpmManagerLock,
} from '../../../../../.vowen/scripts/update/pnpm/lock.mts'

test('inspectPnpmLock parses application and manager documents', () => {
  const lockText = [
    'lockfileVersion: "9.0"',
    'importers:',
    '  .: {}',
    '---',
    'importers:',
    '  .:',
    '    packageManagerDependencies:',
    '      pnpm:',
    '        specifier: ">=12.0.0"',
    '        version: 12.23.0',
    '---',
    'packages: {}',
  ].join('\n')

  const result = inspectPnpmLock(lockText)
  assert.equal(result.application.length, 2)
  assert.match(result.application[0] ?? '', /lockfileVersion/)
  assert.equal(result.application[1]?.trim(), 'packages: {}')
  assert.deepEqual(result.manager, {
    __proto__: null,
    specifier: '>=12.0.0',
    version: '12.23.0',
  })
})

test('inspectPnpmLock returns undefined manager when absent', () => {
  const result = inspectPnpmLock('lockfileVersion: "9.0"\n')
  assert.equal(result.manager, undefined)
  assert.equal(result.application.length, 1)
})

test('inspectPnpmLock rejects malformed YAML', () => {
  assert.throws(() => inspectPnpmLock('importers:\n  bad: [1, 2\n'))
})

test('inspectPnpmLock rejects non-object packageManagerDependencies', () => {
  const text = [
    'importers:',
    '  .:',
    '    packageManagerDependencies: invalid',
  ].join('\n')
  assert.throws(
    () => inspectPnpmLock(text),
    /Invalid packageManagerDependencies in pnpm-lock\.yaml/,
  )
})

test('inspectPnpmLock rejects duplicate pnpm manager documents', () => {
  const doc = [
    'importers:',
    '  .:',
    '    packageManagerDependencies:',
    '      pnpm:',
    '        specifier: "12.23.0"',
    '        version: 12.23.0',
  ].join('\n')
  assert.throws(
    () => inspectPnpmLock(`${doc}\n---\n${doc}`),
    /Invalid pnpm manager selection in pnpm-lock\.yaml/,
  )
})

test('inspectPnpmLock rejects invalid manager selection shape', () => {
  const badShapes = [
    'importers:\n  .:\n    packageManagerDependencies:\n      pnpm: nope\n',
    'importers:\n  .:\n    packageManagerDependencies:\n      pnpm:\n        specifier: "   "\n        version: 12.23.0\n',
    'importers:\n  .:\n    packageManagerDependencies:\n      pnpm:\n        specifier: "12.23.0"\n        version: 12.23.0-rc.1\n',
  ]
  for (const yaml of badShapes) {
    assert.throws(
      () => inspectPnpmLock(yaml),
      /Invalid pnpm manager selection in pnpm-lock\.yaml/,
    )
  }
})

test('readPnpmManagerLock returns undefined for missing file and rethrows other errors', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-lock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(readPnpmManagerLock(path.join(dir, 'missing.yaml')), undefined)
  assert.throws(() => readPnpmManagerLock(dir), { code: 'EISDIR' })

  const lockFile = path.join(dir, 'pnpm-lock.yaml')
  writeFileSync(
    lockFile,
    [
      'importers:',
      '  .:',
      '    packageManagerDependencies:',
      '      pnpm:',
      '        specifier: "12.23.0"',
      '        version: 12.23.0',
    ].join('\n'),
  )
  assert.deepEqual(readPnpmManagerLock(lockFile), {
    __proto__: null,
    specifier: '12.23.0',
    version: '12.23.0',
  })
})
