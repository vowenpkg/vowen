import process from 'node:process'
import { afterEach, expect, it, vi } from 'vitest'

const capabilities = vi.hoisted(() => ({
  platform: 'linux',
  hasUid: true,
  getuid: vi.fn(() => 100),
  directory: true,
  uid: 100,
  mode: 0o700,
  mkdir: vi.fn(async () => undefined),
  chmod: vi.fn(async () => undefined),
  lstat: vi.fn(),
}))
vi.mock(import('../../../packages/pasta/src/node/process.mts'), () => ({
  getNodeProcess: () => ({
    platform: capabilities.platform,
    getuid: capabilities.hasUid ? capabilities.getuid : undefined,
  }),
}))
vi.mock(import('../../../packages/pasta/src/node/fs.mts'), () => ({
  getNodeFs: () => ({
    promises: {
      mkdir: capabilities.mkdir,
      lstat: capabilities.lstat,
      chmod: capabilities.chmod,
    },
  }),
}))
import { ensureIpcDirectory } from '../../../packages/pasta/src/ipc/directory.mts'
import {
  clearTerminalLine,
  resolveWriteStream,
} from '../../../packages/pasta/src/logger/stream.mts'

afterEach(() => {
  capabilities.platform = 'linux'
  capabilities.hasUid = true
  capabilities.directory = true
  capabilities.uid = 100
  capabilities.mode = 0o700
  capabilities.getuid.mockReset().mockReturnValue(100)
  capabilities.mkdir.mockClear()
  capabilities.chmod.mockClear()
  capabilities.lstat.mockReset()
})

it('uses cursor operations only for a TTY and returns the exact requested console stream', () => {
  const tty = {
    isTTY: true,
    cursorTo: vi.fn(),
    clearLine: vi.fn(),
    write: vi.fn(),
  }
  const plain = {
    isTTY: false,
    cursorTo: vi.fn(),
    clearLine: vi.fn(),
    write: vi.fn(),
  }
  clearTerminalLine(tty)
  expect(tty.cursorTo.mock.calls).toEqual([[0]])
  expect(tty.clearLine.mock.calls).toEqual([[0]])
  expect(tty.write).not.toHaveBeenCalled()
  clearTerminalLine(plain)
  expect(plain.write.mock.calls).toEqual([['\r\x1b[K']])
  expect(plain.cursorTo).not.toHaveBeenCalled()
  expect(plain.clearLine).not.toHaveBeenCalled()
  const consoleLike = { _stdout: plain, _stderr: tty }
  expect(resolveWriteStream(consoleLike, 'stdout')).toBe(plain)
  expect(resolveWriteStream(consoleLike, 'stderr')).toBe(tty)
})

it.each([
  {
    platform: 'win32',
    directory: true,
    uid: 100,
    mode: 0o777,
    expected: 'windows',
  },
  {
    platform: 'linux',
    directory: false,
    uid: 100,
    mode: 0o700,
    expected: 'not-directory',
  },
  {
    platform: 'linux',
    directory: true,
    uid: 101,
    mode: 0o700,
    expected: 'foreign-owner',
  },
  {
    platform: 'linux',
    directory: true,
    uid: 100,
    mode: 0o777,
    expected: 'tighten',
  },
  {
    platform: 'linux',
    directory: true,
    uid: 100,
    mode: 0o700,
    expected: 'safe',
  },
  {
    platform: 'linux',
    directory: true,
    uid: 101,
    mode: 0o700,
    expected: 'unknown-owner',
  },
])('validates IPC provider metadata for $expected', async model => {
  Object.assign(capabilities, model)
  capabilities.hasUid = model.expected !== 'unknown-owner'
  capabilities.lstat.mockImplementation(async () => ({
    isDirectory: () => capabilities.directory,
    uid: capabilities.uid,
    mode: capabilities.mode,
  }))
  const operation = ensureIpcDirectory('/caller/ipc/stub.json')
  if (model.expected === 'not-directory') {
    await expect(operation).rejects.toThrow(
      'IPC path is not a directory: /caller/ipc',
    )
  } else if (model.expected === 'foreign-owner') {
    await expect(operation).rejects.toThrow('owned by another user (uid 101)')
  } else {
    await expect(operation).resolves.toBeUndefined()
  }
  expect(capabilities.mkdir.mock.calls).toEqual([
    ['/caller/ipc', { recursive: true, mode: 0o700 }],
  ])
  expect(capabilities.chmod.mock.calls).toEqual(
    model.expected === 'tighten' ? [['/caller/ipc', 0o700]] : [],
  )
  expect(capabilities.lstat).toHaveBeenCalledTimes(
    model.expected === 'windows' ? 0 : 1,
  )
  if (
    model.expected !== 'windows' &&
    model.expected !== 'not-directory' &&
    model.expected !== 'unknown-owner'
  ) {
    expect(capabilities.getuid.mock.contexts).toEqual([process])
  }
})
