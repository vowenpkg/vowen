import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

describe('pnpm command resolution', async () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'pnpm-cmd-test-'))
  const fakeHome = path.join(tmpRoot, 'home')
  const trustedBinDir = path.join(tmpRoot, 'bin')
  mkdirSync(fakeHome, { recursive: true })
  mkdirSync(trustedBinDir, { recursive: true })

  const originalHome = process.env.HOME
  const originalUserProfile = process.env.USERPROFILE
  const originalNpmExecpath = process.env.npm_execpath
  const originalPath = process.env.PATH

  process.env.HOME = fakeHome
  process.env.USERPROFILE = fakeHome

  after(() => {
    if (originalHome === undefined) {
      delete process.env.HOME
    } else {
      process.env.HOME = originalHome
    }
    if (originalUserProfile === undefined) {
      delete process.env.USERPROFILE
    } else {
      process.env.USERPROFILE = originalUserProfile
    }
    if (originalNpmExecpath === undefined) {
      delete process.env.npm_execpath
    } else {
      process.env.npm_execpath = originalNpmExecpath
    }
    if (originalPath === undefined) {
      delete process.env.PATH
    } else {
      process.env.PATH = originalPath
    }
    rmSync(tmpRoot, { recursive: true, force: true })
  })

  const {
    getEnvValue,
    resolvePinnedPathPnpm,
    resolvePnpmCommand,
    resolvePnpmEntry,
  } = await import('../../../../.vowen/scripts/process/pnpm-command.mts')

  it('reads trimmed non-empty environment values', () => {
    process.env.npm_execpath = '   '
    assert.equal(getEnvValue('npm_execpath'), undefined)

    delete process.env.npm_execpath
    assert.equal(getEnvValue('npm_execpath'), undefined)

    process.env.npm_execpath = '/tmp/pnpm.mjs'
    assert.equal(getEnvValue('npm_execpath'), '/tmp/pnpm.mjs')
  })

  it('resolves existing pnpm entries and pnpm.cjs -> pnpm.mjs fallback', () => {
    const direct = path.join(tmpRoot, 'direct-pnpm.cjs')
    writeFileSync(direct, '')
    assert.equal(resolvePnpmEntry(direct), direct)

    const pkgDir = path.join(tmpRoot, 'pnpm-pkg')
    const binDir = path.join(pkgDir, 'bin')
    mkdirSync(binDir, { recursive: true })
    const mjsEntry = path.join(binDir, 'pnpm.mjs')
    const cjsEntry = path.join(binDir, 'pnpm.cjs')
    writeFileSync(mjsEntry, '')
    writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({ name: 'pnpm' }),
    )
    assert.equal(resolvePnpmEntry(cjsEntry), mjsEntry)

    const otherPkgDir = path.join(tmpRoot, 'other-pkg')
    const otherBinDir = path.join(otherPkgDir, 'bin')
    mkdirSync(otherBinDir, { recursive: true })
    writeFileSync(path.join(otherBinDir, 'pnpm.mjs'), '')
    writeFileSync(
      path.join(otherPkgDir, 'package.json'),
      JSON.stringify({ name: 'not-pnpm' }),
    )
    assert.throws(
      () => resolvePnpmEntry(path.join(otherBinDir, 'pnpm.cjs')),
      /Package-manager entrypoint is unavailable/,
    )

    assert.throws(
      () => resolvePnpmEntry(path.join(tmpRoot, 'missing', 'pnpm.cjs')),
      /Package-manager entrypoint is unavailable/,
    )
  })

  it('resolves pnpm commands from npm_execpath, racked bin, PATH, or fallback', () => {
    const jsEntry = path.join(tmpRoot, 'runner.mjs')
    writeFileSync(jsEntry, '')
    process.env.npm_execpath = jsEntry
    assert.deepEqual(resolvePnpmCommand(['test', '--watch']), {
      command: process.execPath,
      args: [jsEntry, 'test', '--watch'],
    })

    const nativeEntry = path.join(tmpRoot, 'pnpm-bin')
    writeFileSync(nativeEntry, '')
    process.env.npm_execpath = nativeEntry
    assert.deepEqual(resolvePnpmCommand(['install']), {
      command: nativeEntry,
      args: ['install'],
    })

    delete process.env.npm_execpath
    assert.deepEqual(resolvePnpmCommand(['--version']), {
      command: 'pnpm',
      args: ['--version'],
    })

    // requireInstalled with missing racked bin and empty PATH throws
    process.env.PATH = ''
    assert.equal(resolvePinnedPathPnpm(), '')
    assert.throws(
      () => resolvePnpmCommand(['--version'], { requireInstalled: true }),
      /Package-manager entrypoint is unavailable/,
    )

    // requireInstalled falls back to trusted PATH executable when racked bin absent
    const pathPnpm = path.join(
      trustedBinDir,
      process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    )
    writeFileSync(pathPnpm, '#!/bin/sh\n')
    chmodSync(pathPnpm, 0o755)
    process.env.PATH = trustedBinDir
    assert.equal(resolvePinnedPathPnpm(), pathPnpm)
    assert.deepEqual(
      resolvePnpmCommand(['build'], { requireInstalled: true }),
      {
        command: pathPnpm,
        args: ['build'],
      },
    )

    // requireInstalled prefers racked binary when present
    const rackedDir = path.join(fakeHome, '.vowen', '_vowen', 'rack', 'pnpm')
    mkdirSync(rackedDir, { recursive: true })
    const rackedPnpm = path.join(
      rackedDir,
      process.platform === 'win32' ? 'pnpm.exe' : 'pnpm',
    )
    writeFileSync(rackedPnpm, '')
    assert.deepEqual(resolvePnpmCommand(['lint'], { requireInstalled: true }), {
      command: rackedPnpm,
      args: ['lint'],
    })
  })
})
