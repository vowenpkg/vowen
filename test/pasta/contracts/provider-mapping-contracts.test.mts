import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const caller = vi.hoisted(() => ({
  platform: 'linux',
  arch: 'x64',
  libc: 'glibc',
  agent: undefined as string | undefined,
  argv: [] as string[],
  vfs: undefined as
    | undefined
    | { has: ReturnType<typeof vi.fn>; extract: ReturnType<typeof vi.fn> },
}))
vi.mock(import('../../../packages/pasta/src/constants/platform.mts'), () => ({
  getLibc: () => caller.libc,
}))
vi.mock(import('../../../packages/pasta/src/node/process.mts'), () => ({
  getNodeProcess: () => caller,
}))
vi.mock(import('../../../packages/pasta/src/env/rewire.mts'), () => ({
  getEnvValue: () => caller.agent,
}))
vi.mock(import('../../../packages/pasta/src/exe/smol/vfs.mts'), () => ({
  getSmolVfs: () => caller.vfs,
}))
import {
  getPythonArch,
  pythonAsset,
} from '../../../packages/pasta/src/external-tools/python/asset-names.mts'
import { getJreArch } from '../../../packages/pasta/src/external-tools/jre/detect-platform-arch.mts'
import { jreFromVfs } from '../../../packages/pasta/src/external-tools/jre/from-vfs.mts'
import {
  detectPackageManager,
  getPackageManagerInfo,
} from '../../../packages/pasta/src/env/package-manager.mts'

afterEach(() => {
  caller.platform = 'linux'
  caller.arch = 'x64'
  caller.libc = 'glibc'
  caller.agent = undefined
  caller.argv = []
  caller.vfs = undefined
})

it.each([
  ['darwin', 'arm64', 'glibc', 'darwin-arm64', 'aarch64-apple-darwin'],
  ['darwin', 'x64', 'glibc', 'darwin-x64', 'x86_64-apple-darwin'],
  ['linux', 'arm64', 'musl', 'linux-arm64-musl', 'aarch64-unknown-linux-musl'],
  ['linux', 'x64', 'musl', 'linux-x64-musl', 'x86_64-unknown-linux-musl'],
  ['linux', 'arm64', 'glibc', 'linux-arm64', 'aarch64-unknown-linux-gnu'],
  ['linux', 'x64', 'glibc', 'linux-x64', 'x86_64-unknown-linux-gnu'],
  ['win32', 'arm64', 'glibc', 'win-arm64', 'aarch64-pc-windows-msvc'],
  ['win32', 'x64', 'glibc', 'win-x64', 'x86_64-pc-windows-msvc'],
])(
  'maps supplied Python release capability %s/%s/%s without downloads',
  (platform, arch, libc, expected, triple) => {
    Object.assign(caller, { platform, arch, libc })
    expect(getPythonArch()).toBe(expected)
    expect(getJreArch()).toBe(expected)
    expect(pythonAsset({ version: '3.13.2', tag: '20250101' })).toEqual({
      assetName: `cpython-3.13.2+20250101-${triple}-install_only.tar.gz`,
      url: `https://github.com/astral-sh/python-build-standalone/releases/download/20250101/cpython-3.13.2%2B20250101-${triple}-install_only.tar.gz`,
    })
  },
)

it.each([
  ['freebsd', 'x64'],
  ['linux', 'riscv64'],
])(
  'leaves unsupported Python capability %s/%s unresolved',
  (platform, arch) => {
    Object.assign(caller, { platform, arch })
    expect(getPythonArch()).toBeUndefined()
    expect(getJreArch()).toBeUndefined()
    expect(pythonAsset({ version: '3.13.2', tag: 'caller' })).toBeUndefined()
  },
)

it('does not fall back from an explicit unsupported Python arch', () => {
  expect(
    pythonAsset({ version: '3.13.2', tag: 'caller', arch: 'not-shipped' }),
  ).toBeUndefined()
  expect(
    pythonAsset({ version: '3.13.2', tag: 'caller', arch: '' }),
  ).toBeUndefined()
})

it.each(['win32', 'linux'])(
  'adapts an injected JRE VFS extraction result for %s',
  async platform => {
    caller.platform = platform
    caller.vfs = {
      has: vi.fn(() => true),
      extract: vi.fn(async () => '/caller/jre'),
    }
    expect(await jreFromVfs()).toEqual({
      javaHome: '/caller/jre',
      javaPath: path.join(
        '/caller/jre',
        'bin',
        platform === 'win32' ? 'java.exe' : 'java',
      ),
      source: 'vfs',
    })
    expect(caller.vfs.has.mock.calls).toEqual([['jre']])
    expect(caller.vfs.extract.mock.calls).toEqual([['jre']])
  },
)

it('does not extract an absent bundled JRE and preserves provider failure identity', async () => {
  expect(await jreFromVfs()).toBeUndefined()
  caller.vfs = { has: vi.fn(() => false), extract: vi.fn() }
  expect(await jreFromVfs()).toBeUndefined()
  expect(caller.vfs.extract).not.toHaveBeenCalled()
  const failure = new Error('provider extraction failure')
  caller.vfs.has.mockReturnValue(true)
  caller.vfs.extract.mockRejectedValue(failure)
  await expect(jreFromVfs()).rejects.toBe(failure)
})

it.each([
  ['/a/pnpm/bin', 'pnpm'],
  ['C:\\pnpm\\bin', 'pnpm'],
  ['/a/yarn/bin', 'yarn'],
  ['C:\\yarn\\bin', 'yarn'],
  ['/a/.yarn/bin', 'yarn'],
  ['C:\\.yarn\\bin', 'yarn'],
  ['/a/bun/bin', 'bun'],
  ['C:\\bun\\bin', 'bun'],
  ['/a/node_modules/bin', 'npm'],
  ['C:\\node_modules\\bin', 'npm'],
  ['/caller/node', undefined],
  ['', undefined],
])(
  'detects package manager from supplied entrypoint %s',
  (entrypoint, expected) => {
    caller.argv = [entrypoint]
    expect(detectPackageManager()).toBe(expected)
    caller.agent = 'unknown/1'
    expect(detectPackageManager()).toBe(expected)
  },
)

it.each(['npm', 'pnpm', 'yarn', 'bun'])(
  'gives the %s user agent priority over binary paths',
  manager => {
    caller.agent = `${manager}/1.2.3 node/v24.0.0`
    caller.argv = ['/a/node_modules/bin']
    expect(detectPackageManager()).toBe(manager)
    expect(getPackageManagerInfo()).toEqual({ name: manager, version: '1.2.3' })
  },
)

it.each([undefined, '', 'incomplete', 'npm/', '/1.0'])(
  'does not invent package metadata from incomplete agent %s',
  agent => {
    caller.agent = agent
    expect(getPackageManagerInfo()).toBeUndefined()
  },
)
