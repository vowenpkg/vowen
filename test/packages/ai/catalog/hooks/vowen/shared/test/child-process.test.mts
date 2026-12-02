import process from 'node:process'
import { once } from 'node:events'

import { describe, expect, it } from 'vitest'

import { spawnDetached, spawnSync } from '../../../../../../../../packages/ai/catalog/hooks/vowen/shared/child-process.mts'

describe('Vowen detached child processes', () => {
  it('swallows launch errors so background work fails open', async () => {
    const child = spawnDetached(`${process.execPath}.missing-vowen-test`, [])
    expect(child).toBeDefined()
    if (!child) {
      return
    }
    const [error] = await once(child, 'error')

    expect((error as NodeJS.ErrnoException).code).toBe('ENOENT')
  })

  it('swallows synchronous spawn errors', () => {
    expect(() => spawnDetached(null as unknown as string, [])).not.toThrow()
  })
})

describe('Vowen synchronous child processes', () => {
  it('keeps the string output contract and exit status', () => {
    const result = spawnSync(process.execPath, [
      '-e',
      "process.stdout.write('\\u001b[31moutput\\u001b[0m'); process.exitCode = 7",
    ])

    expect(result.status).toBe(7)
    expect(result.stdout).toBe('output')
    expect(result.stderr).toBe('')
  })

  it('keeps byte-exact output when string conversion is disabled', () => {
    const result = spawnSync(
      process.execPath,
      ['-e', "process.stdout.write('  output  ')"],
      { stdioString: false },
    )

    expect(result.stdout).toEqual(Buffer.from('  output  '))
  })

  it('returns the native timeout failure without throwing', () => {
    const result = spawnSync(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 1000)'],
      {
        timeout: 20,
      },
    )

    expect(result.status).toBeNull()
    expect(result.error?.code).toBe('ETIMEDOUT')
  })

  it('returns the native launch error without throwing', () => {
    const result = spawnSync(`${process.execPath}.missing-vowen-test`, [])

    expect(result.status).toBeNull()
    expect(result.error?.code).toBe('ENOENT')
  })
})
