import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import process from 'node:process'

import {
  isPathCommand,
  isSpawnError,
  spawn,
  spawnSync,
  spawnSyncSanitized,
} from '../../.vowen/scripts/process/child-process.mts'

describe('child process wrapper', () => {
  it('classifies path-based command names', () => {
    assert.equal(isPathCommand(process.execPath), true)
    assert.equal(isPathCommand('./tool'), true)
    assert.equal(isPathCommand('folder\\tool'), true)
    assert.equal(isPathCommand('node'), false)
  })

  it('recognizes spawn errors by their Node process metadata', () => {
    assert.equal(isSpawnError(new Error('plain')), false)
    assert.equal(
      isSpawnError(Object.assign(new Error('missing'), { code: 'ENOENT' })),
      true,
    )
    assert.equal(isSpawnError({ code: 'ENOENT' }), false)
  })

  it('collects stdout and stderr as strings and exposes the child process', async () => {
    const resultPromise = spawn(process.execPath, [
      '-e',
      "process.stdout.write('out'); process.stderr.write('err')",
    ])
    assert.equal(resultPromise.process.pid !== undefined, true)
    const result = await resultPromise
    assert.equal(result.code, 0)
    assert.equal(result.signal, null)
    assert.equal(result.stdout, 'out')
    assert.equal(result.stderr, 'err')
    assert.equal(result.process, resultPromise.process)
  })

  it('returns failure details when throws is false', async () => {
    const result = await spawn(
      process.execPath,
      ['-e', "process.stderr.write('bad'); process.exitCode = 7"],
      { throws: false },
    )
    assert.equal(result.code, 7)
    assert.equal(result.stderr, 'bad')
  })

  it('rejects with the exit result by default', async () => {
    await assert.rejects(
      spawn(process.execPath, ['-e', 'process.exitCode = 9']),
      error => {
        assert.equal((error as { code: number }).code, 9)
        assert.equal((error as { stdout: string }).stdout, '')
        return true
      },
    )
  })

  it('returns output buffers when stdioString is false', async () => {
    const result = await spawn(
      process.execPath,
      ['-e', 'process.stdout.write(Buffer.from([0, 255]))'],
      { stdioString: false },
    )
    assert.deepEqual(result.stdout, Buffer.from([0, 255]))
    assert.ok(Buffer.isBuffer(result.stderr))
  })

  it('ends timed out children and reports their signal', async () => {
    const result = await spawn(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'],
      { throws: false, timeout: 25 },
    )
    assert.equal(result.code, null)
    assert.equal(result.signal, 'SIGTERM')
  })

  it('runs synchronous commands with string or buffer output', () => {
    const stringResult = spawnSync(process.execPath, [
      '-e',
      "process.stdout.write('sync')",
    ])
    assert.equal(stringResult.stdout, 'sync')

    const bufferResult = spawnSync(
      process.execPath,
      ['-e', 'process.stdout.write(Buffer.from([1, 2]))'],
      { stdioString: false },
    )
    assert.deepEqual(bufferResult.stdout, Buffer.from([1, 2]))
  })

  it('sanitizes bare command lookup and permits explicit executable paths', () => {
    const result = spawnSyncSanitized(process.execPath, [
      '-e',
      "process.stdout.write('ok')",
    ])
    assert.equal(result.stdout, 'ok')

    const sanitized = spawnSyncSanitized('node', [
      '-e',
      "process.stdout.write('safe')",
    ])
    assert.equal(sanitized.stdout, 'safe')
  })
})
