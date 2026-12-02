import process from 'node:process'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import {
  collectDescendantPids,
  killProcessTree,
  resolvePid,
} from '../../../packages/pasta/src/process/spawn/kill-tree.mts'
const state = vi.hoisted(() => ({
  windows: false,
  spawnSync: vi.fn(),
  rows: [] as Array<{ pid: number; ppid: number }>,
}))
vi.mock(
  import('../../../packages/pasta/src/constants/platform.mts'),
  async importOriginal => ({
    ...(await importOriginal()),
    isWin32: () => state.windows,
  }),
)
vi.mock(import('../../../packages/pasta/src/node/child-process.mts'), () => ({
  getNodeChildProcess: () => ({ spawnSync: state.spawnSync }),
}))
vi.mock(import('../../../packages/pasta/src/process/tree.mts'), () => ({
  readProcessTree: () => state.rows,
}))
beforeEach(() => {
  state.windows = false
  state.rows = []
  state.spawnSync.mockReset()
})
afterEach(() => vi.restoreAllMocks())

it.each([0, 128])('interprets the Windows taskkill exit status %s', status => {
  state.windows = true
  state.spawnSync.mockReturnValue({ status })
  expect(killProcessTree(20, { signal: 'SIGTERM' })).toBe(status === 0)
  expect(state.spawnSync.mock.calls).toEqual([
    ['taskkill', ['/T', '/F', '/pid', '20'], { stdio: 'ignore' }],
  ])
})

it('treats an unavailable Windows cleanup command as a best-effort miss', () => {
  state.windows = true
  state.spawnSync.mockImplementation(() => {
    throw new Error('taskkill unavailable')
  })
  expect(killProcessTree(20)).toBe(false)
})

it('signals every descendant and then the parent even if an earlier descendant has exited', () => {
  state.rows = [
    { pid: 21, ppid: 20 },
    { pid: 22, ppid: 20 },
    { pid: 23, ppid: 21 },
  ]
  const kill = vi.spyOn(process, 'kill').mockImplementation(pid => {
    if (pid === 21) {
      throw Object.assign(new Error('gone'), { code: 'ESRCH' })
    }
    return true
  })
  expect(killProcessTree(20, { detached: false, signal: 'SIGKILL' })).toBe(true)
  expect(kill.mock.calls).toEqual([
    [21, 'SIGKILL'],
    [22, 'SIGKILL'],
    [23, 'SIGKILL'],
    [20, 'SIGKILL'],
  ])
  expect(
    collectDescendantPids(
      20,
      new Map([
        [21, 20],
        [22, 20],
      ]),
    ),
  ).toEqual([21, 22])
})

it('signals only the owned process group when detached mode is selected', () => {
  const kill = vi.spyOn(process, 'kill').mockImplementation(() => true)
  expect(killProcessTree({ pid: 20, exitCode: null, signalCode: null })).toBe(
    true,
  )
  expect(kill.mock.calls).toEqual([[-20, 'SIGTERM']])
  expect(
    resolvePid({ pid: '20', exitCode: null, signalCode: null }),
  ).toBeUndefined()
  expect(
    resolvePid({ pid: 1, exitCode: null, signalCode: null }),
  ).toBeUndefined()
})
