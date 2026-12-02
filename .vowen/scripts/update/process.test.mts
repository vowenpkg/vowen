import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import { spawn } from './process.mts'

test('preserves argv and captures both output streams', async () => {
  const result = await spawn(
    process.execPath,
    [
      '-e',
      'process.stdout.write(process.argv[1]); process.stderr.write("err")',
      'arg with spaces',
    ],
    { stdioString: true },
  )

  assert.equal(result.stdout, 'arg with spaces')
  assert.equal(result.stderr, 'err')
  assert.equal(result.code, 0)
  assert.equal(result.exitCode, 0)
})

test('resolves with the exit code when throws is false', async () => {
  const result = await spawn(process.execPath, ['-e', 'process.exit(7)'], {
    throws: false,
  })

  assert.equal(result.code, 7)
  assert.equal(result.exitCode, 7)
})

test('rejects with captured streams and exit code by default', async () => {
  await assert.rejects(
    spawn(
      process.execPath,
      ['-e', 'process.stderr.write("failure"); process.exit(9)'],
      { stdioString: true },
    ),
    { code: 9, exitCode: 9, stderr: 'failure' },
  )
})
