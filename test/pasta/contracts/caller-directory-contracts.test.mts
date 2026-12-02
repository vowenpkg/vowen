import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const caller = vi.hoisted(() => ({
  windows: false,
  home: undefined as string | undefined,
  profile: undefined as string | undefined,
  socketHome: undefined as string | undefined,
  cache: undefined as string | undefined,
  dlx: undefined as string | undefined,
  state: undefined as string | undefined,
  runtime: undefined as string | undefined,
  osHome: vi.fn(() => '/caller/os-home'),
  tmp: vi.fn(() => '/caller/tmp'),
}))
vi.mock(import('../../../packages/pasta/src/constants/platform.mts'), () => ({
  isWin32: () => caller.windows,
}))
vi.mock(import('../../../packages/pasta/src/env/home.mts'), () => ({
  getHome: () => caller.home,
}))
vi.mock(import('../../../packages/pasta/src/env/windows.mts'), () => ({
  getUserprofile: () => caller.profile,
}))
vi.mock(import('../../../packages/pasta/src/env/xdg.mts'), () => ({
  getXdgRuntimeDir: () => caller.runtime,
}))
vi.mock(import('../../../packages/pasta/src/env/socket.mts'), () => ({
  getSocketHome: () => caller.socketHome,
  getSocketCacacheDirEnv: () => caller.cache,
  getSocketDlxDirEnv: () => caller.dlx,
  getSocketStateDirEnv: () => caller.state,
}))
vi.mock(import('../../../packages/pasta/src/node/os.mts'), () => ({
  getNodeOs: () => ({
    homedir: caller.osHome,
    tmpdir: caller.tmp,
    userInfo: () => ({ uid: 1234 }),
  }),
}))
import * as subject from '../../../packages/pasta/src/paths/socket.mts'
import * as dlx from '../../../packages/pasta/src/dlx/paths.mts'
import {
  resetPaths,
  setPath,
} from '../../../packages/pasta/src/paths/rewire.mts'

afterEach(() => {
  caller.windows = false
  caller.home =
    caller.profile =
    caller.socketHome =
    caller.cache =
    caller.dlx =
    caller.state =
    caller.runtime =
      undefined
  caller.osHome.mockReset().mockReturnValue('/caller/os-home')
  caller.tmp.mockReset().mockReturnValue('/caller/tmp')
  resetPaths()
})

it('selects home providers in precedence order and recovers from a restricted OS provider', () => {
  caller.home = '/caller/home'
  caller.profile = '/caller/profile'
  expect(subject.getUserHomeDir()).toBe('/caller/home')
  caller.home = undefined
  expect(subject.getUserHomeDir()).toBe('/caller/profile')
  caller.profile = undefined
  expect(subject.getUserHomeDir()).toBe('/caller/os-home')
  caller.osHome.mockReturnValue('')
  expect(subject.getUserHomeDir()).toBe('/caller/tmp')
  caller.osHome.mockImplementation(() => {
    throw new Error('restricted capability')
  })
  expect(subject.getUserHomeDir()).toBe('/caller/tmp')
})

it('chooses runtime endpoints using supplied Windows, XDG and uid capabilities', () => {
  expect(subject.getRuntimeSocketPath('vowen')).toBe(
    '/caller/tmp/vowen-1234.sock',
  )
  caller.runtime = '/caller/run'
  expect(subject.getRuntimeSocketPath('vowen')).toBe('/caller/run/vowen.sock')
  caller.windows = true
  expect(subject.getRuntimeSocketPath('vowen')).toBe('\\\\.\\pipe\\vowen-sock')
})

it('honors caller directory overrides and constructs package paths without creating directories', () => {
  setPath('socket-user-dir', '/caller/data')
  expect(subject.getSocketHomePath()).toBe('/caller/data')
  expect(subject.getSocketAppDir('vowen')).toBe('/caller/data/_vowen')
  expect(subject.getSocketAppCacheDir('vowen')).toBe(
    '/caller/data/_vowen/cache',
  )
  expect(subject.getSocketAppCacheTtlDir('vowen')).toBe(
    '/caller/data/_vowen/cache/ttl',
  )
  caller.cache = '/caller/content-cache'
  caller.dlx = '/caller/installations'
  caller.state = '/caller/state'
  expect(subject.getSocketCacacheDir()).toBe('/caller/content-cache')
  expect(subject.getSocketDlxDir()).toBe('/caller/installations')
  expect(subject.getSocketStateDir()).toBe('/caller/state')
  expect(subject.getSocketAppStateDir('vowen')).toBe('/caller/state/vowen')
  expect(subject.getSocketAppRuntimeDir('vowen')).toBe(
    '/caller/state/vowen/run',
  )
  expect(subject.getSocketStateDbPath('vowen')).toBe(
    '/caller/state/vowen.sqlite',
  )
  setPath('socket-dlx-dir', '/caller/packages')
  expect(dlx.getDlxPackageDir('@scope/tool')).toBe(
    '/caller/packages/@scope/tool',
  )
  expect(dlx.getDlxPackageNodeModulesDir('@scope/tool')).toBe(
    '/caller/packages/@scope/tool/node_modules',
  )
  expect(dlx.getDlxInstalledPackageDir('@scope/tool')).toBe(
    '/caller/packages/@scope/tool/node_modules/@scope/tool',
  )
  expect(dlx.getDlxPackageJsonPath('tool')).toBe(
    '/caller/packages/tool/node_modules/tool/package.json',
  )
  expect(dlx.isInSocketDlx('/caller/packages/tool')).toBe(true)
  expect(dlx.isInSocketDlx('/caller/packages')).toBe(false)
  expect(dlx.isInSocketDlx('/caller/packages-other/tool')).toBe(false)
  expect(dlx.isInSocketDlx('')).toBe(false)
  expect(
    dlx.isInSocketDlx(path.relative(process.cwd(), '/caller/packages/tool')),
  ).toBe(true)
})

it('resolves explicitly supplied infrastructure roots without reading the real home', () => {
  caller.socketHome = '/caller/root'
  expect(subject.getSocketUserDir()).toBe('/caller/root')
  caller.socketHome = undefined
  caller.home = '/caller/home'
  expect(subject.getSocketUserDir()).toBe('/caller/home/.socket')
  setPath('socket-tool-cache-dir', '/caller/tools')
  expect(subject.getSocketRackDir()).toBe('/caller/tools/rack')
  expect(
    subject.getSocketRackToolDir({ tool: 'vowen', version: '1.0.0' }),
  ).toBe('/caller/tools/rack/vowen/1.0.0')
  expect(subject.getSocketRepoClonesDir()).toBe('/caller/tools/repo-clones')
  expect(subject.getSocketToolCacheBinDir()).toBe('/caller/tools/bin')
  expect(caller.osHome).not.toHaveBeenCalled()
})
