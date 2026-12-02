import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  reportSkippedMirrors,
  writeUnlessMirrored,
} from '../../../../.vowen/scripts/fs/synced-mirrors.mts'

test('writeUnlessMirrored writes writable targets and returns false when unwritable', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-synced-mirrors-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const filePath = path.join(dir, 'writable.txt')
  assert.equal(writeUnlessMirrored(filePath, 'hello\n'), true)
  assert.equal(readFileSync(filePath, 'utf8'), 'hello\n')

  assert.equal(writeUnlessMirrored(filePath, 'updated\n'), true)
  assert.equal(readFileSync(filePath, 'utf8'), 'updated\n')

  // Writing to a directory fails regardless of effective uid.
  const subDir = path.join(dir, 'dir-target')
  mkdirSync(subDir)
  assert.equal(writeUnlessMirrored(subDir, 'nope'), false)

  // Missing parent directory also fails without throwing.
  assert.equal(
    writeUnlessMirrored(path.join(dir, 'missing', 'file.txt'), 'nope'),
    false,
  )

  // Read-only file triggers EACCES for non-root users.
  const readOnlyPath = path.join(dir, 'readonly.txt')
  writeFileSync(readOnlyPath, 'original\n', 'utf8')
  chmodSync(readOnlyPath, 0o444)
  try {
    if (process.getuid?.() !== 0) {
      assert.equal(writeUnlessMirrored(readOnlyPath, 'clobbered\n'), false)
      assert.equal(readFileSync(readOnlyPath, 'utf8'), 'original\n')
    }
  } finally {
    chmodSync(readOnlyPath, 0o644)
  }
})

test('reportSkippedMirrors skips empty lists and warns with each path otherwise', t => {
  const warnings: string[] = []
  t.mock.method(console, 'warn', (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '))
  })

  reportSkippedMirrors('em-dash', [])
  assert.deepEqual(warnings, [])

  reportSkippedMirrors('em-dash', ['.vowen/scripts/a.mts', '.mcp.json'])
  assert.deepEqual(warnings, [
    '[em-dash] --fix skipped 2 read-only mirror(s). Fix these under template/base/universal/ and sync:',
    '  .vowen/scripts/a.mts',
    '  .mcp.json',
  ])
})
