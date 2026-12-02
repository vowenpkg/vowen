import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { spawnWithRetry } from '../../.vowen/scripts/process/spawn-with-retry.mts'

describe('spawnWithRetry', () => {
  it('returns a successful first attempt without waiting', async () => {
    let calls = 0
    let waits = 0
    const result = await spawnWithRetry(
      'command',
      [],
      {},
      {
        spawn: async () => {
          calls++
          return {
            code: 0,
            signal: null,
            stdout: '',
            stderr: '',
            process: {},
          } as never
        },
        sleep: async () => {
          waits++
        },
      },
    )
    assert.equal(result.code, 0)
    assert.equal(calls, 1)
    assert.equal(waits, 0)
  })

  it('retries rejected launches and grows delay up to the configured cap', async () => {
    let calls = 0
    const waits: number[] = []
    const result = await spawnWithRetry(
      'command',
      [],
      {
        retries: 3,
        retryDelayMs: 5,
        retryFactor: 3,
        retryMaxDelayMs: 20,
        throws: false,
      },
      {
        spawn: async () => {
          calls++
          if (calls < 4) {
            throw new Error('temporary launch failure')
          }
          return {
            code: 0,
            signal: null,
            stdout: '',
            stderr: '',
            process: {},
          } as never
        },
        sleep: async milliseconds => {
          waits.push(milliseconds)
        },
      },
    )
    assert.equal(result.code, 0)
    assert.equal(calls, 4)
    assert.deepEqual(waits, [5, 15, 20])
  })

  it('returns a signal terminated result after retrying is exhausted when throws is false', async () => {
    let calls = 0
    let waits = 0
    const result = await spawnWithRetry(
      'command',
      [],
      {
        retries: 2,
        throws: false,
      },
      {
        spawn: async () => {
          calls++
          return {
            code: null,
            signal: 'SIGTERM',
            stdout: '',
            stderr: '',
            process: {},
          } as never
        },
        sleep: async () => {
          waits++
        },
      },
    )
    assert.equal(result.signal, 'SIGTERM')
    assert.equal(calls, 3)
    assert.equal(waits, 2)
  })

  it('throws a failed exit result after the final attempt by default', async () => {
    let calls = 0
    await assert.rejects(
      spawnWithRetry(
        'command',
        [],
        { retries: 1 },
        {
          spawn: async () => {
            calls++
            return {
              code: 4,
              signal: null,
              stdout: '',
              stderr: 'failed',
              process: {},
            } as never
          },
          sleep: async () => {},
        },
      ),
      error => {
        assert.match((error as Error).message, /Command failed: command/)
        assert.equal((error as { code: number }).code, 4)
        return true
      },
    )
    assert.equal(calls, 2)
  })

  it('propagates a final launch error when throws is false', async () => {
    const launchError = new Error('ENOENT')
    await assert.rejects(
      spawnWithRetry(
        'missing',
        [],
        { retries: 0, throws: false },
        {
          spawn: async () => {
            throw launchError
          },
          sleep: async () => {},
        },
      ),
      error => error === launchError,
    )
  })
})
