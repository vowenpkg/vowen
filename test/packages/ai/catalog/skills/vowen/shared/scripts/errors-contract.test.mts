import { runInNewContext } from 'node:vm'

import { describe, expect, it } from 'vitest'

import { isError, isSpawnError } from '../../../../../../../../packages/ai/catalog/skills/vowen/shared/scripts/errors.mts'

describe('Vowen error predicates', () => {
  it('recognizes errors across realms', () => {
    const foreignError = vmError()

    expect(isError(foreignError)).toBe(true)
    expect(isError({ message: 'not an error' })).toBe(false)
  })

  it('requires an Error with a spawn-specific field', () => {
    const spawnError = Object.assign(new Error('missing command'), {
      code: 'ENOENT',
    })

    expect(isSpawnError(spawnError)).toBe(true)
    expect(isSpawnError(new Error('plain error'))).toBe(false)
    expect(isSpawnError({ code: 'ENOENT' })).toBe(false)
  })
})

function vmError(): Error {
  return runInNewContext('new Error("foreign")') as Error
}
