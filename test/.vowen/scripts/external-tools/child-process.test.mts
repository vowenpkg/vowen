import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { spawn } from '../../../../.vowen/scripts/external-tools/child-process.mts'

test('spawn preserves arguments and captures stdout and stderr on exit 0', async () => {
  const result = await spawn(
    process.execPath,
    [
      '-e',
      'process.stdout.write(process.argv[1]); process.stderr.write("err")',
      'arg with spaces',
    ],
    { timeout: 5000 },
  )

  assert.deepEqual(result, {
    code: 0,
    stdout: 'arg with spaces',
    stderr: 'err',
  })
})

test('spawn handles non-pipe stdio when streams are null', async () => {
  const result = await spawn(process.execPath, ['-e', 'process.exit(0)'], {
    stdio: 'ignore',
  })

  assert.deepEqual(result, {
    code: 0,
    stdout: '',
    stderr: '',
  })
})

test('spawn rejects nonzero exits with code, signal, stdout, and stderr', async () => {
  await assert.rejects(
    spawn(process.execPath, [
      '-e',
      'process.stdout.write("out"); process.stderr.write("err"); process.exit(7)',
    ]),
    (
      error: Error & {
        code?: number
        signal?: string | null
        stdout?: string
        stderr?: string
      },
    ) => {
      assert.match(error.message, /exited with code 7/)
      assert.equal(error.code, 7)
      assert.equal(error.signal, null)
      assert.equal(error.stdout, 'out')
      assert.equal(error.stderr, 'err')
      return true
    },
  )
})

test('spawn terminates long-running commands with SIGTERM after timeout', async () => {
  await assert.rejects(
    spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], {
      timeout: 10,
    }),
    (
      error: Error & {
        code?: number
        signal?: string | null
        stdout?: string
        stderr?: string
      },
    ) => {
      assert.match(error.message, /terminated by signal SIGTERM/)
      assert.equal(error.code, 1)
      assert.equal(error.signal, 'SIGTERM')
      assert.equal(error.stdout, '')
      assert.equal(error.stderr, '')
      return true
    },
  )
})

test('spawn rejects on child error both with and without timeout', async t => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cp-test-'))
  t.after(() => rmSync(tempDir, { recursive: true, force: true }))
  const missingBinary = path.join(tempDir, 'nonexistent-binary')

  await assert.rejects(
    spawn(missingBinary, []),
    (error: NodeJS.ErrnoException) => {
      assert.equal(error.code, 'ENOENT')
      return true
    },
  )

  await assert.rejects(
    spawn(missingBinary, [], { timeout: 5000 }),
    (error: NodeJS.ErrnoException) => {
      assert.equal(error.code, 'ENOENT')
      return true
    },
  )
})
