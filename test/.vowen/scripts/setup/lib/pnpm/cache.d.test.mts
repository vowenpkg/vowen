import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  installCachedPnpm as InstallCachedPnpmDecl,
  pnpmArchivePath as PnpmArchivePathDecl,
  pnpmExtractionCommand as PnpmExtractionCommandDecl,
} from '../../../../../../.vowen/scripts/setup/lib/pnpm/cache.d.mts'
import {
  installCachedPnpm,
  pnpmArchivePath,
  pnpmExtractionCommand,
} from '../../../../../../.vowen/scripts/setup/lib/pnpm/cache.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/setup/lib/pnpm/cache.d.mts',
    import.meta.url,
  ),
)

describe('cache.d.mts', () => {
  it('declares pnpmArchivePath, pnpmExtractionCommand, and installCachedPnpm matching cache.mjs', t => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export declare function pnpmArchivePath(',
      'export declare function pnpmExtractionCommand(',
      'export declare function installCachedPnpm(options: {',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedArchivePath: typeof PnpmArchivePathDecl = pnpmArchivePath
    const typedExtractionCommand: typeof PnpmExtractionCommandDecl =
      pnpmExtractionCommand
    const typedInstallCachedPnpm: typeof InstallCachedPnpmDecl =
      installCachedPnpm

    const integrity =
      'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=='
    const archivePath = typedArchivePath(
      '/tmp/pnpm-cache',
      'pnpm-macos-arm64.tar.gz',
      integrity,
    )
    assert.match(
      archivePath,
      /^\/tmp\/pnpm-cache\/[0-9a-f]{128}-pnpm-macos-arm64\.tar\.gz$/u,
    )
    assert.throws(
      () => typedArchivePath('/tmp/pnpm-cache', '../bad.tar.gz', integrity),
      /Invalid pnpm archive name/u,
    )

    const tarCmd = typedExtractionCommand('pnpm-linux-x64.tar.gz', {
      directory: '/tmp/extract',
      platform: 'linux',
    })
    assert.deepEqual(tarCmd, {
      __proto__: null,
      command: 'tar',
      args: ['-xf', 'pnpm-linux-x64.tar.gz'],
    })

    const unzipCmd = typedExtractionCommand('pnpm-win32-x64.zip', {
      directory: '/tmp/extract',
      platform: 'linux',
    })
    assert.equal(unzipCmd.command, 'unzip')
    assert.equal(unzipCmd.env, undefined)

    const psCmd = typedExtractionCommand('pnpm-win32-x64.zip', {
      directory: 'C:\\extract',
      platform: 'win32',
    })
    assert.equal(psCmd.command, 'powershell')
    assert.equal(psCmd.env?.['VOWEN_PNPM_EXTRACT'], 'C:\\extract')

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-cache-decl-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    assert.throws(
      () =>
        typedInstallCachedPnpm({
          activation: { directory: path.join(dir, 'rack'), version: '12.23.0' },
          asset: 'pnpm-macos-arm64.tar.gz',
          cacheDir: path.join(dir, 'cache'),
          integrity,
          installer: path.join(dir, 'install.mjs'),
          offline: true,
          url: 'https://example.invalid/pnpm.tar.gz',
        }),
      /Verified pnpm archive is absent; offline mode cannot download it/u,
    )
  })
})
