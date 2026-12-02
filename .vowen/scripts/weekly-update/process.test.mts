import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import { spawn } from './process.mts'

test('captures stdout and stderr as strings', async () => {
  const result = await spawn(process.execPath, [
    '-e',
    'process.stdout.write("out"); process.stderr.write("err")',
  ])

  assert.equal(result.stdout, 'out')
  assert.equal(result.stderr, 'err')
  assert.equal(result.code, 0)
  assert.equal(result.exitCode, 0)
})

test('rejects on a non-zero exit by default', async () => {
  await assert.rejects(spawn(process.execPath, ['-e', 'process.exit(9)']), {
    code: 9,
    exitCode: 9,
    stdout: '',
    stderr: '',
  })
})

test('resolves with a non-zero exit when throws is false', async () => {
  const result = await spawn(process.execPath, ['-e', 'process.exit(7)'], {
    throws: false,
  })

  assert.equal(result.code, 7)
  assert.equal(result.exitCode, 7)
})
