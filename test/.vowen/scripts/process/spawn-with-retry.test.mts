import assert from 'node:assert/strict'
import process from 'node:process'
import { describe, it } from 'node:test'

import { spawnWithRetry } from '../../../../.vowen/scripts/process/spawn-with-retry.mts'

describe('spawnWithRetry', () => {
  it('runs with default spawn and options for a succeeding command', async () => {
    const result = await spawnWithRetry(process.execPath, [
      '-e',
      'process.exit(0)',
    ])
    assert.equal(result.code, 0)
    assert.equal(result.signal, null)
  })

  it('uses default args and default sleep when retrying a short-lived failure', async () => {
    await assert.rejects(
      spawnWithRetry(
        '/nonexistent/vowen-spawn-with-retry-missing-bin',
        undefined,
        {
          retries: 1,
          retryDelayMs: 1,
          retryMaxDelayMs: 5,
        },
      ),
      error => {
        assert.match((error as Error).message, /ENOENT|Command failed:/)
        return true
      },
    )
  })

  it('returns immediately on exit code 0 without sleeping', async () => {
    let calls = 0
    let sleeps = 0
    const result = await spawnWithRetry(
      'echo',
      ['ok'],
      {},
      {
        spawn: async () => {
          calls += 1
          return {
            code: 0,
            signal: null,
            stdout: 'ok',
            stderr: '',
            process: {} as never,
          }
        },
        sleep: async () => {
          sleeps += 1
        },
      },
    )
    assert.equal(result.code, 0)
    assert.equal(calls, 1)
    assert.equal(sleeps, 0)
  })

  it('does not retry a normal non-zero exit when signal is null', async () => {
    let calls = 0
    const result = await spawnWithRetry(
      'cmd',
      [],
      { retries: 3, throws: false },
      {
        spawn: async () => {
          calls += 1
          return {
            code: 2,
            signal: null,
            stdout: '',
            stderr: 'err',
            process: {} as never,
          }
        },
        sleep: async () => {},
      },
    )
    assert.equal(result.code, 2)
    assert.equal(calls, 1)
  })

  it('retries signal-terminated runs with exponential backoff capped by retryMaxDelayMs', async () => {
    let calls = 0
    const delays: number[] = []
    const result = await spawnWithRetry(
      'cmd',
      [],
      {
        retries: 3,
        retryDelayMs: 10,
        retryFactor: 3,
        retryMaxDelayMs: 25,
      },
      {
        spawn: async () => {
          calls += 1
          if (calls < 3) {
            return {
              code: null,
              signal: 'SIGTERM',
              stdout: '',
              stderr: '',
              process: {} as never,
            }
          }
          return {
            code: 0,
            signal: null,
            stdout: 'done',
            stderr: '',
            process: {} as never,
          }
        },
        sleep: async ms => {
          delays.push(ms)
        },
      },
    )
    assert.equal(result.code, 0)
    assert.equal(calls, 3)
    assert.deepEqual(delays, [10, 25])
  })

  it('returns signal-terminated result when retries exhausted and throws is false', async () => {
    let calls = 0
    const result = await spawnWithRetry(
      'cmd',
      [],
      { retries: 1, throws: false },
      {
        spawn: async () => {
          calls += 1
          return {
            code: null,
            signal: 'SIGKILL',
            stdout: '',
            stderr: '',
            process: {} as never,
          }
        },
        sleep: async () => {},
      },
    )
    assert.equal(result.signal, 'SIGKILL')
    assert.equal(calls, 2)
  })

  it('throws Command failed when non-zero exit occurs and throws is not false', async () => {
    await assert.rejects(
      spawnWithRetry(
        'failing-cmd',
        [],
        { retries: 0 },
        {
          spawn: async () => ({
            code: 7,
            signal: null,
            stdout: '',
            stderr: 'boom',
            process: {} as never,
          }),
          sleep: async () => {},
        },
      ),
      error => {
        assert.equal((error as Error).message, 'Command failed: failing-cmd')
        assert.equal((error as { code: number }).code, 7)
        return true
      },
    )
  })

  it('retries thrown launch errors and rethrows once retries are exhausted', async () => {
    let calls = 0
    const launchError = new Error('ENOENT')
    await assert.rejects(
      spawnWithRetry(
        'missing',
        [],
        { retries: 2, retryDelayMs: 5 },
        {
          spawn: async () => {
            calls += 1
            throw launchError
          },
          sleep: async () => {},
        },
      ),
      error => error === launchError,
    )
    assert.equal(calls, 3)
  })
})
