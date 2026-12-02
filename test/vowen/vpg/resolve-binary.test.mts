import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  detectGuardPlatformSlug,
  guardBinaryName,
  guardPlatformPackageName,
  resolveGuardBinary,
} from '../../../packages/vowen-purl-guard/binary/resolve.mts'

test('detectGuardPlatformSlug covers all 8 release platforms and rejects unsupported targets', () => {
  assert.equal(detectGuardPlatformSlug('darwin', 'arm64'), 'darwin-arm64')
  assert.equal(detectGuardPlatformSlug('darwin', 'x64'), 'darwin-x64')
  assert.equal(detectGuardPlatformSlug('linux', 'arm64', false), 'linux-arm64')
  assert.equal(
    detectGuardPlatformSlug('linux', 'arm64', true),
    'linux-arm64-musl',
  )
  assert.equal(detectGuardPlatformSlug('linux', 'x64', false), 'linux-x64')
  assert.equal(detectGuardPlatformSlug('linux', 'x64', true), 'linux-x64-musl')
  assert.equal(detectGuardPlatformSlug('win32', 'arm64'), 'win32-arm64')
  assert.equal(detectGuardPlatformSlug('win32', 'x64'), 'win32-x64')
  assert.equal(detectGuardPlatformSlug('freebsd', 'x64'), undefined)
  assert.equal(detectGuardPlatformSlug('darwin', 'ia32'), undefined)
  assert.equal(
    guardPlatformPackageName('linux-arm64-musl'),
    '@vowen/guard-linux-arm64-musl',
  )
  assert.equal(guardBinaryName('win32'), 'vowen-purl-guard.exe')
  assert.equal(guardBinaryName('darwin'), 'vowen-purl-guard')
})

test('resolveGuardBinary resolves env override, optionalDependency (including cross-platform .exe), and local Cargo fallback', () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-guard-resolve-'))
  try {
    const envPrimary = path.join(tempRoot, 'primary-guard')
    const envLegacy = path.join(tempRoot, 'legacy-guard')
    writeFileSync(envPrimary, 'bin')
    writeFileSync(envLegacy, 'bin')

    assert.equal(
      resolveGuardBinary({
        env: { VOWEN_GUARD_BIN: envPrimary, VOWEN_PURL_GUARD_BIN: envLegacy },
      }),
      envPrimary,
    )
    assert.equal(
      resolveGuardBinary({ env: { VOWEN_PURL_GUARD_BIN: envLegacy } }),
      envLegacy,
    )
    // Empty VOWEN_GUARD_BIN must fall back to VOWEN_PURL_GUARD_BIN.
    assert.equal(
      resolveGuardBinary({
        env: { VOWEN_GUARD_BIN: '', VOWEN_PURL_GUARD_BIN: envLegacy },
      }),
      envLegacy,
    )
    // A directory path must not be treated as a native binary executable.
    assert.equal(
      resolveGuardBinary({
        env: { VOWEN_GUARD_BIN: tempRoot },
        platform: 'linux',
        arch: 'x64',
        isMusl: true,
        packageDir: path.join(tempRoot, 'empty-dir'),
        resolvePackageJson: () => {
          throw new Error('optional dep absent')
        },
      }),
      undefined,
    )

    const optDir = path.join(tempRoot, 'opt-win32-arm64')
    mkdirSync(optDir, { recursive: true })
    const optPkgJson = path.join(optDir, 'package.json')
    const optExe = path.join(optDir, 'vowen-purl-guard.exe')
    writeFileSync(optPkgJson, '{}')
    writeFileSync(optExe, 'mz')

    assert.equal(
      resolveGuardBinary({
        env: {},
        platform: 'win32',
        arch: 'arm64',
        packageDir: tempRoot,
        resolvePackageJson: spec => {
          assert.equal(spec, '@vowen/guard-win32-arm64/package.json')
          return optPkgJson
        },
      }),
      optExe,
    )

    const cargoDir = path.join(tempRoot, 'target', 'release')
    mkdirSync(cargoDir, { recursive: true })
    const cargoBin = path.join(cargoDir, 'vowen-purl-guard')
    writeFileSync(cargoBin, 'macho')

    assert.equal(
      resolveGuardBinary({
        env: {},
        platform: 'darwin',
        arch: 'arm64',
        packageDir: tempRoot,
        resolvePackageJson: () => {
          throw new Error('optional dep absent')
        },
      }),
      cargoBin,
    )

    assert.equal(
      resolveGuardBinary({
        env: {},
        platform: 'linux',
        arch: 'x64',
        isMusl: true,
        packageDir: path.join(tempRoot, 'empty-dir'),
        resolvePackageJson: () => {
          throw new Error('optional dep absent')
        },
      }),
      undefined,
    )
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})
