import process from 'node:process'

import { describe, expect, it } from 'vitest'

import { spawn } from './process.mts'

describe('browser process helper', () => {
  it('captures stdout and stderr from a successful command', async () => {
    const result = await spawn(
      process.execPath,
      ['-e', "process.stdout.write('out'); process.stderr.write('err')"],
      { stdioString: true },
    )

    expect(result).toMatchObject({
      code: 0,
      signal: null,
      stdout: 'out',
      stderr: 'err',
    })
  })

  it("captures output larger than execFile's default buffer", async () => {
    const result = await spawn(process.execPath, [
      '-e',
      "process.stdout.write('x'.repeat(2 * 1024 * 1024))",
    ])

    expect(result.stdout).toHaveLength(2 * 1024 * 1024)
  })

  it('returns a failed exit code when throws is false', async () => {
    const result = await spawn(
      process.execPath,
      ['-e', "process.stderr.write('failed'); process.exitCode = 7"],
      { stdioString: true, throws: false },
    )

    expect(result.code).toBe(7)
    expect(result.stderr).toBe('failed')
  })

  it('reports the termination signal when a command times out', async () => {
    const result = await spawn(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 1000)'],
      { timeout: 10, throws: false },
    )

    expect(result.code).toBe(-1)
    expect(result.signal).toBe('SIGTERM')
  })

  it('rejects a failed command by default', async () => {
    await expect(
      spawn(process.execPath, ['-e', 'process.exitCode = 7']),
    ).rejects.toMatchObject({ code: 7 })
  })
})
