import { describe, expect, it } from 'vitest'
import process from 'node:process'

import { safeDelete, safeDeleteSync } from '../../../../../../../../packages/ai/catalog/skills/vowen/shared/scripts/safe-delete.mts'

describe('scoped safe deletion', () => {
  it('refuses empty targets synchronously and asynchronously', async () => {
    expect(() => safeDeleteSync('', process.cwd())).toThrow(
      'Refusing to delete',
    )
    await expect(safeDelete('', process.cwd())).rejects.toThrow(
      'Refusing to delete',
    )
  })
})
