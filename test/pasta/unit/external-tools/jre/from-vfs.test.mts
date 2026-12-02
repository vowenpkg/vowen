/**
 * @file Unit tests for jreFromVfs(). On stock Node, `getSmolVfs()` returns
 *   `undefined`, so `jreFromVfs()` must return `undefined` without throwing.
 *   The smol-binary path is covered by Vowen runtime's integration tests.
 */

import { describe, expect, it } from 'vitest'

import {
  JRE_VFS_KEY,
  jreFromVfs,
} from '../../../../../packages/pasta/src/external-tools/jre/from-vfs.mts'

describe('external-tools/jre/from-vfs', () => {
  it('returns undefined on stock Node (no node:smol-vfs)', async () => {
    expect(await jreFromVfs()).toBe(undefined)
  })

  it('exports the canonical VFS path constant', () => {
    expect(JRE_VFS_KEY).toBe('jre')
  })

  it('does not throw when no VFS is available', async () => {
    await expect(jreFromVfs()).resolves.toBe(undefined)
  })
})
