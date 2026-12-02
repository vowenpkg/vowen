import process from 'node:process'

import { describe, expect, it } from 'vitest'

import { spawn } from './child-process.mts'

describe('external tools process helper', () => {
  it('preserves arguments and captures both output streams', async () => {
    const result = await spawn(
      process.execPath,
      [
        '-e',
        'process.stdout.write(process.argv[1]); process.stderr.write("err")',
        'arg with spaces',
      ],
      { stdioString: true },
    )

    expect(result).toEqual({
      code: 0,
      stdout: 'arg with spaces',
      stderr: 'err',
    })
  })

  it('rejects nonzero exits with captured output', async () => {
    await expect(
      spawn(process.execPath, [
        '-e',
        'process.stdout.write("out"); process.stderr.write("err"); process.exit(7)',
      ]),
    ).rejects.toMatchObject({
      code: 7,
      stdout: 'out',
      stderr: 'err',
    })
  })

  it('terminates commands after their timeout', async () => {
    await expect(
      spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1000)'], {
        timeout: 10,
      }),
    ).rejects.toMatchObject({ code: 1, signal: 'SIGTERM' })
  })
})
