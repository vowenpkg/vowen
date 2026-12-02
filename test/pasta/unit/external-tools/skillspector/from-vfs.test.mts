import { describe, expect, test } from 'vitest'

import {
  SKILLSPECTOR_VFS_KEY,
  skillspectorFromVfs,
} from '../../../../../packages/pasta/src/external-tools/skillspector/from-vfs.mts'

describe('external-tools/skillspector/from-vfs', { concurrent: false }, () => {
  test('exports SKILLSPECTOR_VFS_KEY constant', () => {
    expect(SKILLSPECTOR_VFS_KEY).toBe('skillspector')
  })

  test('returns undefined when running outside the smol Node binary', async () => {
    expect(await skillspectorFromVfs()).toBeUndefined()
  })
})
