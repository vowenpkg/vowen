import test from 'node:test'
import assert from 'node:assert/strict'

import { spawn } from '../../template/base/universal/scripts/vowen/external-tools/child-process.mts'

test('child process captures output and rejects with the exit status', async () => {
  const result = await spawn(process.execPath, [
    '-e',
    'process.stdout.write("out"); process.stderr.write("err")',
  ])
  assert.deepEqual(result, { code: 0, stdout: 'out', stderr: 'err' })

  await assert.rejects(
    spawn(process.execPath, [
      '-e',
      'process.stderr.write("failed"); process.exit(7)',
    ]),
    error => {
      assert.equal(error.code, 7)
      assert.equal(error.stderr, 'failed')
      return true
    },
  )
})

test('child process timeout terminates the child and rejects', async () => {
  await assert.rejects(
    spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      timeout: 20,
    }),
    error => {
      assert.equal(error.signal, 'SIGTERM')
      return true
    },
  )
})
