import { afterEach, describe, expect, it } from 'vitest'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { resolveTrustedExecutable } from './executable-path.mts'

const fixtures: string[] = []

afterEach(() => {
  for (const fixture of fixtures.splice(0)) {
    rmSync(fixture, { force: true, recursive: true })
  }
})

describe('resolveTrustedExecutable', () => {
  it('removes unsafe PATH entries and resolves from normalized trusted entries', () => {
    const fixture = makeFixture()
    const untrustedRoot = path.join(fixture, 'checkout')
    const trustedDirectory = path.join(fixture, 'trusted tools')
    mkdirSync(untrustedRoot)
    mkdirSync(trustedDirectory)
    const executable = path.join(trustedDirectory, 'pnpm')
    writeFileSync(executable, '')
    chmodSync(executable, 0o755)

    const result = resolveTrustedExecutable('pnpm', {
      env: {
        Path: [
          `"${trustedDirectory}"`,
          '',
          '.',
          path.join(untrustedRoot, 'node_modules', '.bin'),
        ].join(path.delimiter),
      },
      untrustedRoot,
    })

    expect(result.binPath).toBe(executable)
    expect(result.searchPath).toBe(trustedDirectory)
    expect(result.env.Path).toBe(trustedDirectory)
    expect(result.env.PATH).toBeUndefined()
    expect(result.unsafeEntries).toEqual([
      '',
      '.',
      path.join(untrustedRoot, 'node_modules', '.bin'),
    ])
  })

  it('drops a trusted PATH entry when its executable symlink points into the root', () => {
    const fixture = makeFixture()
    const untrustedRoot = path.join(fixture, 'checkout')
    const trustedDirectory = path.join(fixture, 'trusted')
    mkdirSync(untrustedRoot)
    mkdirSync(trustedDirectory)
    const checkoutExecutable = path.join(untrustedRoot, 'pnpm')
    writeFileSync(checkoutExecutable, '')
    chmodSync(checkoutExecutable, 0o755)
    symlinkSync(checkoutExecutable, path.join(trustedDirectory, 'pnpm'))

    const result = resolveTrustedExecutable('pnpm', {
      env: { PATH: trustedDirectory },
      untrustedRoot,
    })

    expect(result.binPath).toBeUndefined()
    expect(result.trusted).toBe(false)
    expect(result.searchPath).toBe('')
    expect(result.unsafeEntries).toEqual([trustedDirectory])
    expect(result.env.PATH).toBe('')
  })
})

function makeFixture(): string {
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'vowen-executable-path-'))
  fixtures.push(fixture)
  return fixture
}
