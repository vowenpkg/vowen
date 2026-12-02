import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import { splitWindowsPath } from '../../../../packages/pasta/src/paths/windows.mts'

describe('paths/windows', () => {
  it('preserves drive roots and accepts mixed or repeated separators', () => {
    assert.deepEqual(splitWindowsPath('C:\\cache\\helper.exe'), {
      root: 'C:\\',
      parts: ['cache', 'helper.exe'],
    })
    assert.deepEqual(splitWindowsPath('C:/cache//nested\\helper.exe/'), {
      root: 'C:/',
      parts: ['cache', 'nested', 'helper.exe'],
    })
    assert.deepEqual(splitWindowsPath('C:relative\\helper.exe'), {
      root: 'C:',
      parts: ['relative', 'helper.exe'],
    })
    assert.deepEqual(splitWindowsPath('\\cache\\helper.exe'), {
      root: '\\',
      parts: ['cache', 'helper.exe'],
    })
  })

  it('keeps UNC and extended drive roots separate from components', () => {
    assert.deepEqual(splitWindowsPath('\\\\server\\share\\cache\\helper.exe'), {
      root: '\\\\server\\share\\',
      parts: ['cache', 'helper.exe'],
    })
    assert.deepEqual(splitWindowsPath('\\\\?\\C:\\cache\\helper.exe'), {
      root: '\\\\?\\C:\\',
      parts: ['cache', 'helper.exe'],
    })
    assert.deepEqual(
      splitWindowsPath('\\\\?\\UNC\\server\\share\\helper.exe'),
      {
        root: '\\\\?\\UNC\\',
        parts: ['server', 'share', 'helper.exe'],
      },
    )
  })

  it('retains dot components for ancestor checks and handles empty paths', () => {
    assert.deepEqual(splitWindowsPath('C:\\link\\..\\.\\helper.exe'), {
      root: 'C:\\',
      parts: ['link', '..', '.', 'helper.exe'],
    })
    assert.deepEqual(splitWindowsPath(''), { root: '', parts: [] })
    assert.deepEqual(splitWindowsPath('C:\\'), { root: 'C:\\', parts: [] })
    assert.deepEqual(splitWindowsPath('relative'), {
      root: '',
      parts: ['relative'],
    })
  })

  it('preserves device roots, Unicode names, and parent segments', () => {
    assert.deepEqual(splitWindowsPath('\\\\.\\C:\\資料\\..\\file.txt'), {
      root: '\\\\.\\C:\\',
      parts: ['資料', '..', 'file.txt'],
    })
    assert.deepEqual(splitWindowsPath('//server/share/folder/file'), {
      root: '//server/share/',
      parts: ['folder', 'file'],
    })
    assert.deepEqual(splitWindowsPath('..\\folder\\..\\file'), {
      root: '',
      parts: ['..', 'folder', '..', 'file'],
    })
    assert.throws(() => splitWindowsPath(null), TypeError)
  })
})
