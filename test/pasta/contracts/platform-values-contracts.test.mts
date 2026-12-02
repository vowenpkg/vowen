import process from 'node:process'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({
  arch: vi.fn(),
  platform: vi.fn(),
  exists: vi.fn(),
}))
vi.mock(import('../../../packages/pasta/src/node/os.mts'), () => ({
  getNodeOs: () => ({ arch: state.arch, platform: state.platform }),
}))
vi.mock(import('../../../packages/pasta/src/node/fs.mts'), () => ({
  getNodeFs: () => ({ existsSync: state.exists }),
}))
let savedArgv: string[]
beforeEach(() => {
  savedArgv = process.argv
  process.argv = [process.execPath, 'vowen-fixture.mts']
  state.arch.mockReset()
  state.platform.mockReset()
  state.exists.mockReset()
  vi.resetModules()
})
afterEach(() => {
  process.argv = savedArgv
})

it.each([
  { os: 'darwin', arch: 'arm64', musl: false, target: 'darwin-arm64' },
  { os: 'win32', arch: 'x64', musl: false, target: 'win32-x64' },
  { os: 'linux', arch: 'x64', musl: false, target: 'linux-x64' },
  { os: 'linux', arch: 'arm64', musl: true, target: 'linux-arm64-musl' },
])(
  'reports and memoizes the supplied OS/architecture capabilities $target',
  async ({ os, arch, musl, target }) => {
    state.arch.mockReturnValue(arch)
    state.platform.mockReturnValue(os)
    state.exists.mockImplementation(
      filename => musl && filename === '/lib/ld-musl-aarch64.so.1',
    )
    const subject =
      await import('../../../packages/pasta/src/constants/platform.mts')
    expect(subject.getArch()).toBe(arch)
    expect(subject.getArch()).toBe(arch)
    expect(subject.getOs()).toBe(os)
    expect(subject.getTarget()).toBe(target)
    expect(subject.getTarget()).toBe(target)
    expect(subject.getLibc()).toBe(
      os === 'linux' ? (musl ? 'musl' : 'glibc') : undefined,
    )
    expect(subject.isDarwin()).toBe(os === 'darwin')
    expect(subject.isWin32()).toBe(os === 'win32')
    expect(subject.isPosix()).toBe(os !== 'win32')
    expect(state.arch).toHaveBeenCalledTimes(1)
    expect(state.platform).toHaveBeenCalledTimes(1)
    expect(state.exists).toHaveBeenCalledTimes(
      os !== 'linux' ? 0 : musl ? 2 : 4,
    )
    expect(subject.NATIVE_MESSAGING_HOST).toBe(false)
  },
)

it.each([
  ['chrome-extension://fixture-id/', true],
  ['https://example.test', false],
])(
  'recognizes the native messaging argv value %s',
  async (argument, expected) => {
    state.arch.mockReturnValue('arm64')
    state.platform.mockReturnValue('darwin')
    process.argv.push(argument)
    const subject =
      await import('../../../packages/pasta/src/constants/platform.mts')
    expect(subject.NATIVE_MESSAGING_HOST).toBe(expected)
  },
)
