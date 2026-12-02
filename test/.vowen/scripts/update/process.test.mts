import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import { spawn } from '../../../../.vowen/scripts/update/process.mts'

test('preserves argv, defaults stdio to pipe, and captures strings', async () => {
  const result = await spawn(process.execPath, [
    '-e',
    'process.stdout.write(process.argv[1]); process.stderr.write("err")',
    'arg with spaces',
  ])

  assert.equal(result.stdout, 'arg with spaces')
  assert.equal(result.stderr, 'err')
  assert.equal(result.code, 0)
  assert.equal(result.exitCode, 0)
  assert.equal(result.signal, null)
})

test('returns Buffers when stdioString is false', async () => {
  const result = await spawn(
    process.execPath,
    ['-e', 'process.stdout.write("ok"); process.stderr.write("warn")'],
    { stdioString: false },
  )

  assert.ok(Buffer.isBuffer(result.stdout))
  assert.ok(Buffer.isBuffer(result.stderr))
  assert.equal(result.stdout.toString(), 'ok')
  assert.equal(result.stderr.toString(), 'warn')
})

test('supports stdio ignore without attaching stream listeners', async () => {
  const result = await spawn(process.execPath, ['-e', 'process.exit(0)'], {
    stdio: 'ignore',
  })

  assert.equal(result.code, 0)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, '')
})

test('resolves with exit code when throws is false', async () => {
  const result = await spawn(process.execPath, ['-e', 'process.exit(7)'], {
    throws: false,
  })

  assert.equal(result.code, 7)
  assert.equal(result.exitCode, 7)
  assert.equal(result.signal, null)
})

test('rejects with captured streams and exit code by default', async () => {
  await assert.rejects(
    spawn(
      process.execPath,
      ['-e', 'process.stderr.write("failure"); process.exit(9)'],
      { stdioString: true },
    ),
    { code: 9, exitCode: 9, stderr: 'failure', cmd: process.execPath },
  )
})

test('handles signal termination when throws is true and false', async () => {
  await assert.rejects(
    spawn(process.execPath, ['-e', 'process.kill(process.pid, "SIGTERM")']),
    error => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /exited with SIGTERM/)
      return true
    },
  )

  const nonThrowing = await spawn(
    process.execPath,
    ['-e', 'process.kill(process.pid, "SIGTERM")'],
    { throws: false },
  )
  assert.equal(nonThrowing.signal, 'SIGTERM')
  assert.equal(nonThrowing.code, null)
})

test('rejects on spawn error event for nonexistent binary', async () => {
  await assert.rejects(spawn('__nonexistent_vowen_test_binary_99999__', []), {
    code: 'ENOENT',
  })
})
