import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  isAttendedAppleSession,
  runApplePrivateCommand,
} from '../../../../../.vowen/scripts/registry/apple/util.mts'

function restoreDescriptor(
  target: object,
  key: PropertyKey,
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor) {
    Object.defineProperty(target, key, descriptor)
  } else {
    Reflect.deleteProperty(target, key)
  }
}

test('isAttendedAppleSession requires darwin platform and TTY stdin', t => {
  const platformDescriptor = Object.getOwnPropertyDescriptor(
    process,
    'platform',
  )
  const ttyDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  t.after(() => {
    restoreDescriptor(process, 'platform', platformDescriptor)
    restoreDescriptor(process.stdin, 'isTTY', ttyDescriptor)
  })

  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: 'darwin',
  })
  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: true,
  })
  assert.equal(isAttendedAppleSession(), true)

  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: false,
  })
  assert.equal(isAttendedAppleSession(), false)

  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: 'linux',
  })
  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: true,
  })
  assert.equal(isAttendedAppleSession(), false)
})

test('runApplePrivateCommand handles success, stdin input, non-zero exit, spawn error, and synchronous throw', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'apple-util-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const okNoInput = await runApplePrivateCommand(
    process.execPath,
    ['-e', 'process.stdin.on("end", () => process.exit(0))'],
    dir,
  )
  assert.deepEqual(okNoInput, { code: 0, stdout: '' })

  const okWithInput = await runApplePrivateCommand(
    process.execPath,
    [
      '-e',
      'let s = ""; process.stdin.on("data", c => s += c); process.stdin.on("end", () => process.exit(s === "secret" ? 0 : 2))',
    ],
    dir,
    { input: 'secret', timeoutMs: 5000 },
  )
  assert.deepEqual(okWithInput, { code: 0, stdout: '' })

  const failedExit = await runApplePrivateCommand(
    process.execPath,
    ['-e', 'process.exit(3)'],
    dir,
  )
  assert.deepEqual(failedExit, { code: 1, stdout: '' })

  const missingCmd = await runApplePrivateCommand(
    path.join(dir, 'does-not-exist'),
    [],
    dir,
  )
  assert.deepEqual(missingCmd, { code: 1, stdout: '' })

  const syncThrow = await runApplePrivateCommand(
    process.execPath,
    ['-e', 'process.exit(0)'],
    dir,
    { timeoutMs: -1 },
  )
  assert.deepEqual(syncThrow, { code: 1, stdout: '' })
})
