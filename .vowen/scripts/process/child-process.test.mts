import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  isSpawnError,
  spawn,
  spawnSync,
  spawnSyncSanitized,
} from './child-process.mts'

const fixtures: string[] = []

afterEach(() => {
  for (const fixture of fixtures.splice(0)) {
    rmSync(fixture, { force: true, recursive: true })
  }
})

describe('Vowen child processes', () => {
  it('identifies process errors without classifying unrelated errors', () => {
    expect(
      isSpawnError(Object.assign(new Error('missing'), { code: 'ENOENT' })),
    ).toBe(true)
    expect(isSpawnError(new Error('unrelated'))).toBe(false)
    expect(isSpawnError('missing')).toBe(false)
  })

  it('captures string output and resolves non-zero exits when throws is false', async () => {
    const result = await spawn(
      process.execPath,
      [
        '-e',
        'process.stdout.write("out"); process.stderr.write("err"); process.exit(7)',
      ],
      { stdio: 'pipe', throws: false },
    )
    expect(result).toMatchObject({ code: 7, stdout: 'out', stderr: 'err' })
  })

  it('rejects non-zero exits by default', async () => {
    await expect(
      spawn(process.execPath, ['-e', 'process.exit(3)'], { stdio: 'ignore' }),
    ).rejects.toMatchObject({ code: 3 })
  })

  it('exposes child streams through the process handle', async () => {
    const child = spawn(
      process.execPath,
      ['-e', 'process.stdin.pipe(process.stdout)'],
      { stdio: 'pipe' },
    )
    child.process.stdin?.end('input')
    await expect(child).resolves.toMatchObject({ code: 0, stdout: 'input' })
  })

  it('keeps synchronous execution synchronous with captured output', () => {
    const result = spawnSync(process.execPath, [
      '-e',
      'process.stdout.write("ok")',
    ])
    expect(result).toMatchObject({ status: 0, stdout: 'ok' })
  })

  it('preserves Node buffer encoding options', () => {
    const result = spawnSync(
      process.execPath,
      ['-e', 'process.stdout.write(Buffer.from([0xff]))'],
      { encoding: 'buffer' },
    )
    expect(Buffer.isBuffer(result.stdout)).toBe(true)
    expect(result.stdout).toEqual(Buffer.from([0xff]))
  })

  it.skipIf(process.platform === 'win32')(
    'does not execute a bare command supplied by the working directory',
    () => {
      const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-safe-spawn-'))
      fixtures.push(root)
      const untrustedDirectory = path.join(root, 'node_modules', '.bin')
      mkdirSync(untrustedDirectory, { recursive: true })
      const executable = path.join(untrustedDirectory, 'cargo')
      writeFileSync(executable, '#!/bin/sh\nprintf untrusted\n')
      chmodSync(executable, 0o755)

      const result = spawnSyncSanitized('cargo', [], {
        cwd: root,
        env: { PATH: untrustedDirectory },
        encoding: 'utf8',
      })

      expect(result.status).toBeNull()
      expect(result.error?.code).toBe('ENOENT')
      expect(result.stdout).toBeUndefined()
    },
  )
})
