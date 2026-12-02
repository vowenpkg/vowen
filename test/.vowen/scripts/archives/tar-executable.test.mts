import assert from 'node:assert/strict'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import { tarExecutable } from '../../../../.vowen/scripts/archives/tar-executable.mts'
import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'

describe('tarExecutable', () => {
  it('returns "tar" on POSIX platforms', () => {
    for (const platform of ['darwin', 'linux', 'freebsd'] as const) {
      assert.equal(tarExecutable(platform), 'tar')
      assert.equal(tarExecutable(platform, 'C:\\Windows'), 'tar')
    }
  })

  it('uses explicit systemRoot on win32', () => {
    assert.equal(
      tarExecutable('win32', 'D:\\WinNT'),
      path.join('D:\\WinNT', 'System32', 'tar.exe'),
    )
  })

  it('reads SystemRoot from env on win32 when systemRoot argument is omitted', () => {
    const result = withEnvSync({ SystemRoot: 'E:\\Windows' }, () =>
      tarExecutable('win32'),
    )
    assert.equal(result, path.join('E:\\Windows', 'System32', 'tar.exe'))
  })

  it('falls back to C:\\Windows on win32 when SystemRoot is unset', () => {
    const result = withEnvSync({ SystemRoot: undefined }, () =>
      tarExecutable('win32'),
    )
    assert.equal(result, path.join('C:\\Windows', 'System32', 'tar.exe'))
  })

  it('uses process.platform and env SystemRoot when called with no arguments', () => {
    const result = withEnvSync({ SystemRoot: 'F:\\Win' }, () => tarExecutable())
    const expected =
      process.platform === 'win32'
        ? path.join('F:\\Win', 'System32', 'tar.exe')
        : 'tar'
    assert.equal(result, expected)
  })
})
