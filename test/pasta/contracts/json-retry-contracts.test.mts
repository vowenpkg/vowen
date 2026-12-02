import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getEditableJsonClass,
  readFile,
  retryWrite,
} from '../../../packages/pasta/src/json/edit.mts'

const state = vi.hoisted(() => ({
  platform: 'linux',
  read: vi.fn(),
  write: vi.fn(),
  writeSync: vi.fn(),
  exists: vi.fn(),
  sleep: vi.fn(),
}))
vi.mock(import('../../../packages/pasta/src/node/process.mts'), () => ({
  getNodeProcess: () => ({ platform: state.platform }),
}))
vi.mock(import('../../../packages/pasta/src/node/fs.mts'), () => ({
  getNodeFs: () => ({
    promises: { readFile: state.read, writeFile: state.write },
    writeFileSync: state.writeSync,
    existsSync: state.exists,
  }),
}))
vi.mock(import('../../../packages/pasta/src/promises/timers.mts'), () => ({
  sleep: state.sleep,
}))
beforeEach(() => {
  state.platform = 'linux'
  for (const mock of [
    state.read,
    state.write,
    state.writeSync,
    state.exists,
    state.sleep,
  ]) {
    mock.mockReset()
  }
  state.exists.mockReturnValue(true)
})
const errno = (code: string) => Object.assign(new Error(code), { code })

describe('JSON read retries through injected filesystem capabilities', () => {
  it('retries an ENOENT read once on Unix and returns the content', async () => {
    state.read
      .mockRejectedValueOnce(errno('ENOENT'))
      .mockResolvedValueOnce('{"ready":true}')
    expect(await readFile('/fixture.json')).toBe('{"ready":true}')
    expect(state.read).toHaveBeenCalledTimes(2)
    expect(state.sleep.mock.calls).toEqual([[20]])
  })

  it('uses the bounded Windows read retry schedule', async () => {
    state.platform = 'win32'
    const missing = errno('ENOENT')
    for (let attempt = 0; attempt < 5; attempt += 1) {
      state.read.mockRejectedValueOnce(missing)
    }
    state.read.mockResolvedValueOnce('ready')
    expect(await readFile('/fixture.json')).toBe('ready')
    expect(state.read).toHaveBeenCalledTimes(6)
    expect(state.sleep.mock.calls).toEqual([[50], [100], [150], [200], [250]])
  })

  it('propagates the final ENOENT instead of retrying indefinitely', async () => {
    const missing = errno('ENOENT')
    state.read.mockRejectedValue(missing)
    await expect(readFile('/fixture.json')).rejects.toBe(missing)
    expect(state.read).toHaveBeenCalledTimes(2)
    expect(state.sleep.mock.calls).toEqual([[20]])
  })

  it.each(['not an Error', errno('EACCES')])(
    'propagates a non-retriable read failure %#',
    async failure => {
      state.read.mockRejectedValue(failure)
      await expect(readFile('/fixture.json')).rejects.toBe(failure)
      expect(state.read).toHaveBeenCalledTimes(1)
      expect(state.sleep).not.toHaveBeenCalled()
      await expect(
        getEditableJsonClass().load('/fixture.json', { create: true }),
      ).rejects.toBe(failure)
    },
  )
})

describe('JSON write retries through injected filesystem capabilities', () => {
  it('backs off for each retryable write error and preserves the complete payload', async () => {
    state.write
      .mockRejectedValueOnce(errno('EBUSY'))
      .mockRejectedValueOnce(errno('ENOENT'))
      .mockRejectedValueOnce(errno('EPERM'))
      .mockResolvedValueOnce(undefined)
    await expect(
      retryWrite('/fixture.json', '{"complete":true}', 3, 2),
    ).resolves.toBeUndefined()
    expect(state.write.mock.calls).toEqual(
      Array.from({ length: 4 }, () => ['/fixture.json', '{"complete":true}']),
    )
    expect(state.sleep.mock.calls).toEqual([[2], [4], [8]])
  })

  it('propagates a final retryable write failure after the budget is exhausted', async () => {
    const failure = errno('EBUSY')
    state.write.mockRejectedValue(failure)
    await expect(retryWrite('/fixture.json', '{}', 1, 3)).rejects.toBe(failure)
    expect(state.write).toHaveBeenCalledTimes(2)
    expect(state.sleep.mock.calls).toEqual([[3]])
  })

  it.each(['not an Error', errno('EACCES')])(
    'does not retry a non-retriable write failure %#',
    async failure => {
      state.write.mockRejectedValue(failure)
      await expect(retryWrite('/fixture.json', '{}')).rejects.toBe(failure)
      expect(state.write).toHaveBeenCalledTimes(1)
      expect(state.sleep).not.toHaveBeenCalled()
    },
  )

  it('waits for a Windows write to become visible before reporting success', async () => {
    state.platform = 'win32'
    state.exists
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true)
    await expect(retryWrite('/fixture.json', '{}')).resolves.toBeUndefined()
    expect(state.exists.mock.calls).toEqual([
      ['/fixture.json'],
      ['/fixture.json'],
      ['/fixture.json'],
    ])
    expect(state.sleep.mock.calls).toEqual([[50], [20], [40], [10]])
  })

  it('bounds Windows visibility checks even if the new file stays invisible', async () => {
    state.platform = 'win32'
    state.exists.mockReturnValue(false)
    await expect(retryWrite('/fixture.json', '{}')).resolves.toBeUndefined()
    expect(state.exists).toHaveBeenCalledTimes(5)
    expect(state.sleep.mock.calls).toEqual([
      [50],
      [20],
      [40],
      [60],
      [80],
      [100],
    ])
  })

  it.each(['async', 'sync'])(
    'sorts keys in the emitted %s file contents',
    async mode => {
      const EditableJson = getEditableJsonClass()
      const instance = await EditableJson.create('/fixture.json', {
        data: { zebra: 1, apple: 2 },
      })
      expect(
        await (mode === 'async'
          ? instance.save({ sort: true })
          : instance.saveSync({ sort: true })),
      ).toBe(true)
      const written =
        mode === 'async' ? state.write.mock.calls : state.writeSync.mock.calls
      expect(written).toHaveLength(1)
      expect(written[0][0]).toBe('/fixture.json')
      expect(written[0][1]).toBe('{\n  "apple": 2,\n  "zebra": 1\n}\n')
      expect(JSON.parse(written[0][1])).toEqual({ apple: 2, zebra: 1 })
    },
  )
})
