import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { cleanupRuntimeTlsTrust as CleanupRuntimeTlsTrustDecl } from '../../../../../../.vowen/scripts/setup/tls/trust/cleanup.d.mts'
import { cleanupRuntimeTlsTrust } from '../../../../../../.vowen/scripts/setup/tls/trust/cleanup.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/setup/tls/trust/cleanup.d.mts',
    import.meta.url,
  ),
)

describe('tls-trust-cleanup.d.mts', () => {
  it('declares cleanupRuntimeTlsTrust matching tls-trust-cleanup.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    for (const fragment of [
      'export function cleanupRuntimeTlsTrust(',
      'directory: string | undefined',
      'allowedDirectoryRoot?: string | undefined',
      'inheritedDirectory?: string | undefined',
      '): void',
    ]) {
      assert.ok(content.includes(fragment), `missing declaration: ${fragment}`)
    }

    const typedCleanup: typeof CleanupRuntimeTlsTrustDecl =
      cleanupRuntimeTlsTrust
    assert.equal(typeof typedCleanup, 'function')
  })

  it('ignores undefined or inherited directories and removes owned runtime directories', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-tls-cleanup-root-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const typedCleanup: typeof CleanupRuntimeTlsTrustDecl =
      cleanupRuntimeTlsTrust

    typedCleanup(undefined)
    const inherited = path.join(root, 'vowen-tls-runtime-inherited')
    mkdirSync(inherited, { mode: 0o700 })
    writeFileSync(path.join(inherited, 'marker.txt'), 'keep', 'utf8')
    typedCleanup(inherited, {
      allowedDirectoryRoot: root,
      inheritedDirectory: inherited,
    })
    assert.equal(
      readFileSync(path.join(inherited, 'marker.txt'), 'utf8'),
      'keep',
    )

    const owned = path.join(root, 'vowen-tls-runtime-owned123')
    mkdirSync(owned, { mode: 0o700 })
    writeFileSync(path.join(owned, 'bundle.pem'), 'pem', 'utf8')
    typedCleanup(owned, { allowedDirectoryRoot: root })
    assert.throws(() => readFileSync(path.join(owned, 'bundle.pem'), 'utf8'))
  })

  it('refuses unowned, non-private, or symlinked directories', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-tls-cleanup-guard-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const typedCleanup: typeof CleanupRuntimeTlsTrustDecl =
      cleanupRuntimeTlsTrust

    const badName = path.join(root, 'other-dir')
    mkdirSync(badName, { mode: 0o700 })
    assert.throws(
      () => typedCleanup(badName, { allowedDirectoryRoot: root }),
      /refused an unowned directory/u,
    )

    const outside = path.join(os.tmpdir(), 'vowen-tls-runtime-outside')
    assert.throws(
      () => typedCleanup(outside, { allowedDirectoryRoot: root }),
      /refused an unowned directory/u,
    )

    const target = path.join(root, 'real-target')
    mkdirSync(target, { mode: 0o700 })
    const symlinkDir = path.join(root, 'vowen-tls-runtime-symlink1')
    symlinkSync(target, symlinkDir)
    assert.throws(
      () => typedCleanup(symlinkDir, { allowedDirectoryRoot: root }),
      /requires a private real directory/u,
    )

    if (process.platform !== 'win32') {
      const publicDir = path.join(root, 'vowen-tls-runtime-public1')
      mkdirSync(publicDir, { mode: 0o755 })
      chmodSync(publicDir, 0o755)
      assert.throws(
        () => typedCleanup(publicDir, { allowedDirectoryRoot: root }),
        /requires a private real directory/u,
      )
    }
  })
})
