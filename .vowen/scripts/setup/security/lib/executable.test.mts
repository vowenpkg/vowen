import path from 'node:path'
import process from 'node:process'

import { describe, expect, it } from 'vitest'

import { whichSync } from './executable.mts'

describe('whichSync', () => {
  it('resolves an executable from the supplied PATH', () => {
    const command = path.basename(process.execPath)
    const result = whichSync(command, {
      nothrow: true,
      path: path.dirname(process.execPath),
    })

    expect(result).toBeTruthy()
    expect(path.isAbsolute(result!)).toBe(true)
  })

  it('returns null when the command is not found', () => {
    expect(
      whichSync('vowen-command-that-does-not-exist', { nothrow: true }),
    ).toBeNull()
  })
})
