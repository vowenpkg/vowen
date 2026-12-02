import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  installToolAtomically,
  validateToolExecutable,
} from '../../../../../../../../../template/base/universal/.github/actions/vowen/_shared/install/atomic.mts'

test('validateToolExecutable accepts executable files inside directory and rejects invalid or incomplete targets', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-atomic-validate-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const exePath = path.join(dir, 'bin', 'tool')
  mkdirSync(path.dirname(exePath), { recursive: true })
  writeFileSync(exePath, '#!/bin/sh\n')
  chmodSync(exePath, 0o755)
  validateToolExecutable(dir, path.join('bin', 'tool'))

  for (const badPath of [
    '/bin/sh',
    '',
    '.',
    '..',
    path.join('..', 'outside'),
  ]) {
    assert.throws(
      () => validateToolExecutable(dir, badPath),
      /Tool executable path is invalid/,
    )
  }

  assert.throws(
    () => validateToolExecutable(dir, 'missing-tool'),
    /Tool installation is incomplete/,
  )

  const nonExec = path.join(dir, 'non-exec')
  writeFileSync(nonExec, 'data')
  chmodSync(nonExec, 0o644)
  assert.throws(
    () => validateToolExecutable(dir, 'non-exec'),
    /Tool installation is incomplete/,
  )

  const subdir = path.join(dir, 'subdir')
  mkdirSync(subdir)
  chmodSync(subdir, 0o755)
  assert.throws(
    () => validateToolExecutable(dir, 'subdir'),
    err =>
      err instanceof Error &&
      /Tool installation is incomplete/.test(err.message) &&
      err.cause instanceof Error &&
      err.cause.message === 'Not a file',
  )
})

test('installToolAtomically installs into destination and cleans staging on non-zero exit', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-atomic-install-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const destination = path.join(dir, 'nested', 'tool-v1')
  const exitCode = await installToolAtomically({
    destination,
    executable: 'tool',
    install: async staging => {
      const exe = path.join(staging, 'tool')
      writeFileSync(exe, '#!/bin/sh\n')
      chmodSync(exe, 0o755)
      return 0
    },
  })
  assert.equal(exitCode, 0)
  assert.equal(existsSync(path.join(destination, 'tool')), true)
  assert.deepEqual(readdirSync(path.dirname(destination)), ['tool-v1'])

  const failedDest = path.join(dir, 'nested', 'failed-tool')
  const failCode = await installToolAtomically({
    destination: failedDest,
    executable: 'tool',
    install: async staging => {
      writeFileSync(path.join(staging, 'partial'), 'junk')
      return 2
    },
  })
  assert.equal(failCode, 2)
  assert.equal(existsSync(failedDest), false)
  assert.deepEqual(readdirSync(path.dirname(failedDest)), ['tool-v1'])
})

test('installToolAtomically handles existing valid or incomplete destinations and unexpected rename errors', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-atomic-race-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const existingValid = path.join(dir, 'existing-valid')
  mkdirSync(existingValid, { recursive: true })
  writeFileSync(path.join(existingValid, 'tool'), '#!/bin/sh\n')
  chmodSync(path.join(existingValid, 'tool'), 0o755)

  const raceResult = await installToolAtomically({
    destination: existingValid,
    executable: 'tool',
    install: async staging => {
      const exe = path.join(staging, 'tool')
      writeFileSync(exe, '#!/bin/sh\n')
      chmodSync(exe, 0o755)
      return 0
    },
  })
  assert.equal(raceResult, 0)

  const existingIncomplete = path.join(dir, 'existing-incomplete')
  mkdirSync(existingIncomplete, { recursive: true })
  writeFileSync(path.join(existingIncomplete, 'stale'), 'incomplete')

  await assert.rejects(
    () =>
      installToolAtomically({
        destination: existingIncomplete,
        executable: 'tool',
        install: async staging => {
          const exe = path.join(staging, 'tool')
          writeFileSync(exe, '#!/bin/sh\n')
          chmodSync(exe, 0o755)
          return 0
        },
      }),
    /Tool installation is incomplete/,
  )

  const existingFile = path.join(dir, 'existing-file')
  writeFileSync(existingFile, 'not a directory')
  await assert.rejects(
    () =>
      installToolAtomically({
        destination: existingFile,
        executable: 'tool',
        install: async staging => {
          const exe = path.join(staging, 'tool')
          writeFileSync(exe, '#!/bin/sh\n')
          chmodSync(exe, 0o755)
          return 0
        },
      }),
    (err: NodeJS.ErrnoException) =>
      err.code !== 'EEXIST' && err.code !== 'ENOTEMPTY',
  )
})
