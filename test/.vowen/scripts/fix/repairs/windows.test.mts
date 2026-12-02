import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { repairWindowsPlatformLiteral } from '../../../../../.vowen/scripts/fix/repairs/windows.mts'

function createTempFile(
  t: test.TestContext,
  name: string,
  content: string,
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-windows-repair-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const filePath = path.join(dir, name)
  writeFileSync(filePath, content, 'utf8')
  return filePath
}

test('repairWindowsPlatformLiteral returns false when source fails to parse', t => {
  const original = 'const broken = (\n'
  const filePath = createTempFile(t, 'broken.mts', original)

  const changed = repairWindowsPlatformLiteral(filePath)

  assert.equal(changed, false)
  assert.equal(readFileSync(filePath, 'utf8'), original)
})

test('repairWindowsPlatformLiteral returns false when no matching platform literal comparisons exist', t => {
  const original = [
    "const a = process.platform == 'win32'",
    "const b = process['platform'] === 'win32'",
    "const c = process.arch === 'win32'",
    "const d = other.platform === 'win32'",
    "const e = process.platform === 'linux'",
    "const f = 'win32' === 'win32'",
    '',
  ].join('\n')
  const filePath = createTempFile(t, 'no-match.mts', original)

  const changed = repairWindowsPlatformLiteral(filePath)

  assert.equal(changed, false)
  assert.equal(readFileSync(filePath, 'utf8'), original)
})

test('repairWindowsPlatformLiteral returns false when another process identifier is present', t => {
  const original = [
    "const isWin = process.platform === 'win32'",
    'process.exit(isWin ? 0 : 1)',
    '',
  ].join('\n')
  const filePath = createTempFile(t, 'unsafe-process.mts', original)

  const changed = repairWindowsPlatformLiteral(filePath)

  assert.equal(changed, false)
  assert.equal(readFileSync(filePath, 'utf8'), original)
})

test('repairWindowsPlatformLiteral returns false when an isWin32 identifier already exists', t => {
  const original = [
    'const isWin32 = () => false',
    "const flag = process.platform === 'win32' || isWin32()",
    '',
  ].join('\n')
  const filePath = createTempFile(t, 'existing-iswin32.mts', original)

  const changed = repairWindowsPlatformLiteral(filePath)

  assert.equal(changed, false)
  assert.equal(readFileSync(filePath, 'utf8'), original)
})

test('repairWindowsPlatformLiteral rewrites === and !== in both operand orders without shebang', t => {
  const original = [
    "const a = process.platform === 'win32'",
    "const b = 'win32' === process.platform",
    "const c = process.platform !== 'win32'",
    "const d = 'win32' !== process.platform",
    '',
  ].join('\n')
  const filePath = createTempFile(t, 'rewrite-plain.mts', original)

  const changed = repairWindowsPlatformLiteral(filePath)

  assert.equal(changed, true)
  assert.equal(
    readFileSync(filePath, 'utf8'),
    [
      "import { isWin32 } from '../../constants/platform.mts'",
      'const a = isWin32()',
      'const b = isWin32()',
      'const c = !isWin32()',
      'const d = !isWin32()',
      '',
    ].join('\n'),
  )
})

test('repairWindowsPlatformLiteral preserves shebang and inserts import after it', t => {
  const original = [
    '#!/usr/bin/env node',
    "const ok = process.platform !== 'win32'",
    '',
  ].join('\n')
  const filePath = createTempFile(t, 'rewrite-shebang.mts', original)

  const changed = repairWindowsPlatformLiteral(filePath)

  assert.equal(changed, true)
  assert.equal(
    readFileSync(filePath, 'utf8'),
    [
      '#!/usr/bin/env node',
      "import { isWin32 } from '../../constants/platform.mts'",
      'const ok = !isWin32()',
      '',
    ].join('\n'),
  )
})
