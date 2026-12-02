import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import type { Stats } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'

interface FsPromisesMockState {
  lstatOverride?:
    | ((
        target: string,
        realLstat: (p: string) => Promise<Stats>,
      ) => Promise<Stats>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.tlsTrustDisabledCaDirectoryMocks')
const mockState: FsPromisesMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:disabled-ca-fs-promises') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs/promises'
          export * from 'node:fs/promises'
          const state = globalThis[Symbol.for('vowen.test.tlsTrustDisabledCaDirectoryMocks')]
          export async function lstat(target) {
            if (state.lstatOverride) {
              return state.lstatOverride(target, realFs.lstat)
            }
            return realFs.lstat(target)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/tls/trust/disabled-ca-directory.mts',
      ) &&
      specifier === 'node:fs/promises'
    ) {
      return { shortCircuit: true, url: 'mock:disabled-ca-fs-promises' }
    }
    return nextResolve(specifier, context)
  },
})

const { ensureTlsTrustDisabledCaDirectory, isTlsTrustDisabledCaDirectorySafe } =
  await import('../../../../../../.vowen/scripts/setup/tls/trust/disabled-ca-directory.mts')

afterEach(() => {
  mockState.lstatOverride = undefined
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('tls-trust-disabled-ca-directory', () => {
  it('creates a private disabled CA directory with README and validates idempotently', async t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-disabled-ca-ok-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const dir = path.join(root, 'nested', 'disabled-ca-dir')
    await ensureTlsTrustDisabledCaDirectory(dir)

    assert.equal(await isTlsTrustDisabledCaDirectorySafe(dir), true)
    assert.equal(statSync(dir).mode & 0o777, 0o700)
    const readmePath = path.join(dir, 'README.md')
    assert.equal(statSync(readmePath).mode & 0o777, 0o600)
    assert.match(readFileSync(readmePath, 'utf8'), /# Disabled CA directory/u)

    // Chmod directory to permissive mode; ensure resets it to 0o700.
    chmodSync(dir, 0o755)
    assert.equal(await isTlsTrustDisabledCaDirectorySafe(dir), false)
    await ensureTlsTrustDisabledCaDirectory(dir)
    assert.equal(await isTlsTrustDisabledCaDirectorySafe(dir), true)
  })

  it('rejects non-directories, symlinks, and non-ENOENT directory errors', async t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-disabled-ca-dir-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const filePath = path.join(root, 'not-a-dir')
    writeFileSync(filePath, 'data', 'utf8')
    await assert.rejects(
      () => ensureTlsTrustDisabledCaDirectory(filePath),
      /path is not a directory/u,
    )
    assert.equal(await isTlsTrustDisabledCaDirectorySafe(filePath), false)

    // Parent is a regular file -> lstat throws ENOTDIR (non-ENOENT rethrow).
    await assert.rejects(
      () => ensureTlsTrustDisabledCaDirectory(path.join(filePath, 'child')),
      (error: NodeJS.ErrnoException) => error.code === 'ENOTDIR',
    )

    const realDir = path.join(root, 'real-dir')
    mkdirSync(realDir, { mode: 0o700 })
    const linkDir = path.join(root, 'link-dir')
    symlinkSync(realDir, linkDir)
    await assert.rejects(
      () => ensureTlsTrustDisabledCaDirectory(linkDir),
      /path is not a directory/u,
    )
    assert.equal(await isTlsTrustDisabledCaDirectorySafe(linkDir), false)

    assert.equal(
      await isTlsTrustDisabledCaDirectorySafe(path.join(root, 'missing')),
      false,
    )

    // TOCTOU guard: second lstat after mkdir returns non-directory.
    const toctouDir = path.join(root, 'toctou-dir')
    let calls = 0
    mockState.lstatOverride = async (target, realLstat) => {
      if (target === toctouDir) {
        calls += 1
        if (calls === 2) {
          return {
            isDirectory: () => false,
            isSymbolicLink: () => false,
          } as Stats
        }
      }
      return realLstat(target)
    }
    await assert.rejects(
      () => ensureTlsTrustDisabledCaDirectory(toctouDir),
      /path is not a directory/u,
    )
  })

  it('rejects unexpected directory contents and unsafe or modified README files', async t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-disabled-ca-bad-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))

    // Empty directory is unsafe.
    const emptyDir = path.join(root, 'empty')
    mkdirSync(emptyDir, { mode: 0o700 })
    assert.equal(await isTlsTrustDisabledCaDirectorySafe(emptyDir), false)

    // Unexpected file in directory.
    const extraDir = path.join(root, 'extra')
    mkdirSync(extraDir, { mode: 0o700 })
    writeFileSync(path.join(extraDir, 'rogue.pem'), 'cert', 'utf8')
    await assert.rejects(
      () => ensureTlsTrustDisabledCaDirectory(extraDir),
      /contains unexpected files/u,
    )
    assert.equal(await isTlsTrustDisabledCaDirectorySafe(extraDir), false)

    // README is a directory.
    const readmeAsDir = path.join(root, 'readme-dir')
    mkdirSync(path.join(readmeAsDir, 'README.md'), {
      recursive: true,
      mode: 0o700,
    })
    chmodSync(readmeAsDir, 0o700)
    await assert.rejects(
      () => ensureTlsTrustDisabledCaDirectory(readmeAsDir),
      /README is unsafe or modified/u,
    )
    assert.equal(await isTlsTrustDisabledCaDirectorySafe(readmeAsDir), false)

    // README is a symlink.
    const readmeAsLink = path.join(root, 'readme-link')
    await ensureTlsTrustDisabledCaDirectory(readmeAsLink)
    const targetFile = path.join(root, 'readme-target')
    writeFileSync(targetFile, 'target', 'utf8')
    rmSync(path.join(readmeAsLink, 'README.md'))
    symlinkSync(targetFile, path.join(readmeAsLink, 'README.md'))
    await assert.rejects(
      () => ensureTlsTrustDisabledCaDirectory(readmeAsLink),
      /README is unsafe or modified/u,
    )
    assert.equal(await isTlsTrustDisabledCaDirectorySafe(readmeAsLink), false)

    // README has unsafe permissions.
    const badPerms = path.join(root, 'bad-perms')
    await ensureTlsTrustDisabledCaDirectory(badPerms)
    chmodSync(path.join(badPerms, 'README.md'), 0o644)
    await assert.rejects(
      () => ensureTlsTrustDisabledCaDirectory(badPerms),
      /README is unsafe or modified/u,
    )
    assert.equal(await isTlsTrustDisabledCaDirectorySafe(badPerms), false)

    // README has modified contents.
    const badContent = path.join(root, 'bad-content')
    await ensureTlsTrustDisabledCaDirectory(badContent)
    writeFileSync(path.join(badContent, 'README.md'), 'tampered', 'utf8')
    await assert.rejects(
      () => ensureTlsTrustDisabledCaDirectory(badContent),
      /README is unsafe or modified/u,
    )
    assert.equal(await isTlsTrustDisabledCaDirectorySafe(badContent), false)

    // Non-ENOENT error on README read (e.g. mode 0o000 -> EACCES on readFile).
    const unreadable = path.join(root, 'unreadable-readme')
    await ensureTlsTrustDisabledCaDirectory(unreadable)
    const unreadableReadme = path.join(unreadable, 'README.md')
    chmodSync(unreadableReadme, 0o000)
    await assert.rejects(
      () => ensureTlsTrustDisabledCaDirectory(unreadable),
      (error: NodeJS.ErrnoException) => error.code === 'EACCES',
    )
    chmodSync(unreadableReadme, 0o600)
  })
})
