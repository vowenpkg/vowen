import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import { spawn } from '../../../../.vowen/scripts/weekly-update/process.mts'

describe('weekly-update/process', () => {
  it('captures stdout and stderr as strings by default', async () => {
    const result = await spawn(process.execPath, [
      '-e',
      'process.stdout.write("hello"); process.stderr.write("warn")',
    ])

    assert.equal(result.code, 0)
    assert.equal(result.exitCode, 0)
    assert.equal(result.signal, null)
    assert.equal(result.stdout, 'hello')
    assert.equal(result.stderr, 'warn')
  })

  it('returns Buffer outputs when stdioString is false', async () => {
    const result = await spawn(
      process.execPath,
      [
        '-e',
        'process.stdout.write("buf-out"); process.stderr.write("buf-err")',
      ],
      { stdioString: false },
    )

    assert.equal(Buffer.isBuffer(result.stdout), true)
    assert.equal(Buffer.isBuffer(result.stderr), true)
    assert.equal(result.stdout.toString(), 'buf-out')
    assert.equal(result.stderr.toString(), 'buf-err')
  })

  it('supports stdio ignore with empty outputs', async () => {
    const result = await spawn(
      process.execPath,
      [
        '-e',
        'process.stdout.write("ignored"); process.stderr.write("ignored")',
      ],
      { stdio: 'ignore' },
    )

    assert.equal(result.code, 0)
    assert.equal(result.stdout, '')
    assert.equal(result.stderr, '')
  })

  it('respects cwd and shell options', async t => {
    const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'vowen-wu-process-'))
    t.after(() => rmSync(tmpdir, { recursive: true, force: true }))

    const result = await spawn(
      `"${process.execPath}" -e "process.stdout.write(process.cwd())"`,
      [],
      { cwd: tmpdir, shell: true },
    )

    assert.equal(result.code, 0)
    assert.equal(result.stdout, realpathSync(tmpdir))
  })

  it('rejects on non-zero exit by default and resolves when throws is false', async () => {
    await assert.rejects(
      spawn(process.execPath, [
        '-e',
        'process.stderr.write("boom"); process.exit(5)',
      ]),
      err => {
        const error = err as Error & Record<string, unknown>
        assert.match(error.message, /exited with 5/)
        assert.equal(error['code'], 5)
        assert.equal(error['exitCode'], 5)
        assert.equal(error['signal'], null)
        assert.equal(error['stderr'], 'boom')
        assert.equal(error['cmd'], process.execPath)
        assert.deepEqual(error['args'], [
          '-e',
          'process.stderr.write("boom"); process.exit(5)',
        ])
        return true
      },
    )

    const nonThrowing = await spawn(
      process.execPath,
      ['-e', 'process.exit(4)'],
      { throws: false },
    )
    assert.equal(nonThrowing.code, 4)
    assert.equal(nonThrowing.exitCode, 4)
    assert.equal(nonThrowing.signal, null)
  })

  it('handles signal termination for both throws true and throws false', async () => {
    await assert.rejects(
      spawn(process.execPath, ['-e', 'process.kill(process.pid, "SIGTERM")']),
      err => {
        const error = err as Error & Record<string, unknown>
        assert.match(error.message, /exited with SIGTERM/)
        assert.equal(error['code'], null)
        assert.equal(error['exitCode'], null)
        assert.equal(error['signal'], 'SIGTERM')
        return true
      },
    )

    const nonThrowing = await spawn(
      process.execPath,
      ['-e', 'process.kill(process.pid, "SIGTERM")'],
      { throws: false },
    )
    assert.equal(nonThrowing.code, null)
    assert.equal(nonThrowing.signal, 'SIGTERM')
  })

  it('rejects when spawning a missing binary', async () => {
    await assert.rejects(
      spawn('vowen-nonexistent-binary-for-test-99999', []),
      /ENOENT|spawn/,
    )
  })
})
