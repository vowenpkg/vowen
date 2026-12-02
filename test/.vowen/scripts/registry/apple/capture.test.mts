import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { captureAppleCommand } from '../../../../../.vowen/scripts/registry/apple/capture.mts'

test('captureAppleCommand captures stdout and stderr on success', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'apple-capture-ok-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const result = await captureAppleCommand(
    process.execPath,
    [
      '-e',
      "process.stdout.write('hello-out'); process.stderr.write('hello-err')",
    ],
    dir,
  )

  assert.deepEqual(result, {
    code: 0,
    stdout: 'hello-out',
    stderr: 'hello-err',
  })
})

test('captureAppleCommand rejects invalid maxBytes and timeoutMs options', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'apple-capture-opts-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const invalidOptions = [
    { maxBytes: 0 },
    { maxBytes: -10 },
    { maxBytes: 1.5 },
    { maxBytes: Number.MAX_SAFE_INTEGER + 1 },
    { timeoutMs: 0 },
    { timeoutMs: -1 },
    { timeoutMs: 2.5 },
    { timeoutMs: Number.MAX_SAFE_INTEGER + 1 },
  ]

  for (const options of invalidOptions) {
    const result = await captureAppleCommand(
      process.execPath,
      ['-e', 'process.exit(0)'],
      dir,
      options,
    )
    assert.deepEqual(result, { code: 1, stdout: '', stderr: '' })
  }
})

test('captureAppleCommand returns failure result on non-zero exit, missing binary, maxBytes overflow, and timeout', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'apple-capture-fail-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const nonZero = await captureAppleCommand(
    process.execPath,
    ['-e', 'process.exit(2)'],
    dir,
  )
  assert.deepEqual(nonZero, { code: 1, stdout: '', stderr: '' })

  const missingCmd = await captureAppleCommand(
    path.join(dir, 'nonexistent-binary'),
    [],
    dir,
  )
  assert.deepEqual(missingCmd, { code: 1, stdout: '', stderr: '' })

  const maxBufferExceeded = await captureAppleCommand(
    process.execPath,
    ['-e', "process.stdout.write('x'.repeat(256))"],
    dir,
    { maxBytes: 32 },
  )
  assert.deepEqual(maxBufferExceeded, { code: 1, stdout: '', stderr: '' })

  const timedOut = await captureAppleCommand(
    process.execPath,
    ['-e', 'setTimeout(() => {}, 5000)'],
    dir,
    { timeoutMs: 50 },
  )
  assert.deepEqual(timedOut, { code: 1, stdout: '', stderr: '' })
})
