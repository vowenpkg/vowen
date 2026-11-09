import process from 'node:process'

import { describe, expect, it } from 'vitest'

import { spawn, spawnSync } from './child-process.mts'

describe('security setup child processes', () => {
  it('captures output and the zero exit code', async () => {
    const result = await spawn(
      process.execPath,
      ['-e', 'process.stdout.write("\\u001b[31mready\\u001b[39m")'],
      { stdio: 'pipe' },
    )

    expect(result).toEqual({
      code: 0,
      exitCode: 0,
      stdout: 'ready',
      stderr: '',
    })
  })

  it('rejects with captured output and the child exit code', async () => {
    await expect(
      spawn(
        process.execPath,
        [
          '-e',
          'process.stdout.write("out"); process.stderr.write("err"); process.exit(7)',
        ],
        { stdio: 'pipe' },
      ),
    ).rejects.toMatchObject({
      code: 7,
      stdout: 'out',
      stderr: 'err',
    })
  })

  it('trims captured output from synchronous children', () => {
    const result = spawnSync(
      process.execPath,
      ['-e', 'process.stdout.write("\\u001b[31m ready \\u001b[39m")'],
      { stdio: 'pipe' },
    )

    expect(result.status).toBe(0)
    expect(result.stdout).toBe('ready')
  })
})
