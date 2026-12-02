import { describe, expect, test } from 'vitest'

import {
  UV_VFS_KEY,
  uvFromVfs,
} from '../../../../../packages/pasta/src/external-tools/uv/from-vfs.mts'

describe('external-tools/uv/from-vfs', { concurrent: false }, () => {
  test('exports UV_VFS_KEY constant', () => {
    expect(UV_VFS_KEY).toBe('uv')
  })

  test('returns undefined when running outside the smol Node binary', async () => {
    expect(await uvFromVfs()).toBeUndefined()
  })
})
