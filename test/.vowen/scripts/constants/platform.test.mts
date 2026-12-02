import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import os from 'node:os'
import process from 'node:process'
import test from 'node:test'

import type * as platformModule from '../../../../.vowen/scripts/constants/platform.mts'
import {
  getArch,
  getLibc,
  getOs,
  getTarget,
  isDarwin,
  isPosix,
  isWin32,
} from '../../../../.vowen/scripts/constants/platform.mts'

type PlatformModule = typeof platformModule

const PLATFORM_SPECIFIER = '../../../../.vowen/scripts/constants/platform.mts'

test('platform helpers report the current host OS, arch, libc, and target', () => {
  assert.equal(getOs(), process.platform)
  assert.equal(getArch(), os.arch())
  assert.equal(getArch(), os.arch())
  assert.equal(isWin32(), process.platform === 'win32')
  assert.equal(isDarwin(), process.platform === 'darwin')
  assert.equal(isPosix(), process.platform !== 'win32')

  const firstLibc = getLibc()
  const secondLibc = getLibc()
  assert.equal(firstLibc, secondLibc)
  if (process.platform === 'linux') {
    assert.ok(firstLibc === 'glibc' || firstLibc === 'musl')
  } else {
    assert.equal(firstLibc, undefined)
  }

  assert.equal(
    getTarget(),
    `${process.platform}-${os.arch()}${firstLibc === 'musl' ? '-musl' : ''}`,
  )
})

test('platform helpers handle linux musl, linux glibc, and win32 via isolated mocks', async t => {
  let activeCase: 'none' | 'linux-musl' | 'linux-glibc' | 'win32' = 'none'

  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        activeCase !== 'none' &&
        (specifier === 'node:process' ||
          specifier === 'node:os' ||
          specifier === 'node:fs')
      ) {
        return {
          shortCircuit: true,
          url: `mock:platform/${activeCase}/${specifier.slice('node:'.length)}`,
        }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url.startsWith('mock:platform/')) {
        const [, testCase, mod] = url.split('/')
        if (mod === 'process') {
          const mockPlatform = testCase === 'win32' ? 'win32' : 'linux'
          return {
            format: 'module',
            shortCircuit: true,
            source: `export default { platform: ${JSON.stringify(mockPlatform)} };`,
          }
        }
        if (mod === 'os') {
          const mockArch = testCase === 'linux-glibc' ? 'arm64' : 'x64'
          return {
            format: 'module',
            shortCircuit: true,
            source: `export default { arch: () => ${JSON.stringify(mockArch)} };`,
          }
        }
        if (mod === 'fs') {
          const hasMusl = testCase === 'linux-musl'
          return {
            format: 'module',
            shortCircuit: true,
            source: `export function existsSync(p) { return ${hasMusl} && p === '/lib/ld-musl-x86_64.so.1'; }`,
          }
        }
      }
      return nextLoad(url, context)
    },
  })

  t.after(() => {
    activeCase = 'none'
    hook.deregister()
  })

  // Note: On non-Linux hosts, lines 23-31 of platform.mts (`if (platform === 'linux')`)
  // are unreachable in the single un-mocked host evaluation; the cases below verify
  // those Linux musl/glibc and win32 branches via isolated registerHooks imports.
  activeCase = 'linux-musl'
  const linuxMusl = (await import(
    `${PLATFORM_SPECIFIER}?case=linux-musl`
  )) as PlatformModule
  assert.equal(linuxMusl.getOs(), 'linux')
  assert.equal(linuxMusl.getArch(), 'x64')
  assert.equal(linuxMusl.getLibc(), 'musl')
  assert.equal(linuxMusl.getLibc(), 'musl')
  assert.equal(linuxMusl.getTarget(), 'linux-x64-musl')
  assert.equal(linuxMusl.isWin32(), false)
  assert.equal(linuxMusl.isDarwin(), false)
  assert.equal(linuxMusl.isPosix(), true)

  activeCase = 'linux-glibc'
  const linuxGlibc = (await import(
    `${PLATFORM_SPECIFIER}?case=linux-glibc`
  )) as PlatformModule
  assert.equal(linuxGlibc.getOs(), 'linux')
  assert.equal(linuxGlibc.getArch(), 'arm64')
  assert.equal(linuxGlibc.getLibc(), 'glibc')
  assert.equal(linuxGlibc.getLibc(), 'glibc')
  assert.equal(linuxGlibc.getTarget(), 'linux-arm64')

  activeCase = 'win32'
  const win32Mod = (await import(
    `${PLATFORM_SPECIFIER}?case=win32`
  )) as PlatformModule
  assert.equal(win32Mod.getOs(), 'win32')
  assert.equal(win32Mod.getLibc(), undefined)
  assert.equal(win32Mod.getTarget(), 'win32-x64')
  assert.equal(win32Mod.isWin32(), true)
  assert.equal(win32Mod.isDarwin(), false)
  assert.equal(win32Mod.isPosix(), false)
})
