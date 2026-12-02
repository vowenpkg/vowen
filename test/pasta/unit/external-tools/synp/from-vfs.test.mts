import { describe, expect, test } from 'vitest'

import {
  SYNP_VFS_KEY,
  synpFromVfs,
} from '../../../../../packages/pasta/src/external-tools/synp/from-vfs.mts'

describe('external-tools/synp/from-vfs', { concurrent: false }, () => {
  test('exports SYNP_VFS_KEY constant', () => {
    expect(SYNP_VFS_KEY).toBe('synp')
  })

  test('returns undefined when running outside the smol Node binary', async () => {
    expect(await synpFromVfs()).toBeUndefined()
  })
})
