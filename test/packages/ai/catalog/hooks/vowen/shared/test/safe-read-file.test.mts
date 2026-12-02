import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { safeReadFileSync } from '../../../../../../../../packages/ai/catalog/hooks/vowen/shared/safe-read-file.mts'

describe('safeReadFileSync', () => {
  it('reads UTF-8 text and returns undefined when reading fails', () => {
    const filePath = fileURLToPath(import.meta.url)
    const absentPath = `${filePath}.missing`

    expect(safeReadFileSync(filePath)).toContain("from '../../../../../../../../packages/ai/catalog/hooks/vowen/shared/safe-read-file.mts'")
    expect(safeReadFileSync(absentPath)).toBeUndefined()
  })
})
