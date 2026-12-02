import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  installPurlGuardRuntimeSync,
  pnpmProxyShimLines,
  purlGuardSetupPath,
  refreshPnpmShim,
} from '../../../../../.vowen/scripts/setup/vpg/tools.mts'
import { purlGuardBinaryPath } from '../../../../../packages/vowen-purl-guard/shims.mts'

test('installPurlGuardRuntimeSync invokes the published platform asset installer', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vowen-purl-runtime-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const repoRoot = path.join(root, 'repo')
  const runtimeRoot = path.join(root, 'runtime')
  let installerArgs = []
  const proxy = installPurlGuardRuntimeSync(repoRoot, runtimeRoot, false, {
    spawnSync: (_command, args) => {
      installerArgs = args
      const destination = purlGuardBinaryPath(runtimeRoot, false)
      mkdirSync(path.dirname(destination), { recursive: true })
      writeFileSync(destination, 'downloaded', { mode: 0o700 })
      return { status: 0 }
    },
  })
  assert.equal(proxy, path.join(runtimeRoot, 'bin/vowen-purl-guard'))
  assert.ok(installerArgs.includes('--install-runtime-only'))
  assert.ok(installerArgs.includes('--platform'))
  assert.equal(await readFile(proxy, 'utf8'), 'downloaded')
  assert.equal((await stat(proxy)).mode & 0o777, 0o700)
})

test('pnpmProxyShimLines retains pin enforcement and invokes the PURL Guard', () => {
  const posix = pnpmProxyShimLines({
    real: '/tools/pnpm',
    proxy: '/runtime/bin/vowen-purl-guard',
    version: '12.23.0',
    windows: false,
  }).join('\n')
  assert.match(posix, /managed binary.*canonical pin/u)
  assert.match(posix, /wanted 12\.23\.0/u)
  assert.match(posix, /VOWEN_PURL_GUARD_ACTIVE_PNPM/u)
  assert.match(posix, /vowen-purl-guard/u)

  const windows = pnpmProxyShimLines({
    real: 'C:\\tools\\pnpm.exe',
    proxy: 'C:\\runtime\\bin\\vowen-purl-guard.exe',
    version: '12.23.0',
    windows: true,
  }).join('\n')
  assert.match(windows, /pnpm_pin_ok/u)
  assert.match(windows, /VOWEN_PURL_GUARD_ACTIVE_PNPM/u)
  assert.match(windows, /C:\\runtime\\bin\\vowen-purl-guard\.exe/u)
})

test('refreshPnpmShim installs runtime and atomically writes the pinned proxy shim', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vowen-purl-pnpm-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const repoRoot = path.join(root, 'repo')
  const runtimeRoot = path.join(root, 'runtime')
  const shimDir = path.join(root, 'bin')
  await mkdir(shimDir, { recursive: true })
  const real = path.join(root, 'managed-pnpm')
  await writeFile(real, '#!/bin/sh\n', { mode: 0o700 })
  const shim = refreshPnpmShim(real, {
    repoRoot,
    runtimeRoot,
    shimDir,
    pnpmVersion: '12.23.0',
    windows: false,
    installRuntime: (_repoRoot, root, windows) =>
      purlGuardBinaryPath(root, windows),
  })
  assert.equal(shim, path.join(shimDir, 'pnpm'))
  const body = await readFile(shim, 'utf8')
  assert.match(body, /VOWEN_PURL_GUARD_ACTIVE_PNPM/u)
  assert.match(body, /12\.23\.0/u)
  assert.match(body, /vowen-purl-guard/u)
  assert.equal((await stat(shim)).mode & 0o111, 0o111)
})

test('purlGuardSetupPath resolves the shared setup entry', () => {
  assert.match(purlGuardSetupPath(), /setup\/vpg\/shims\.mts$/u)
})
