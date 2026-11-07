// MIT licensed. See LICENSE in the generated library.

/**
 * @file `opengrepFromVfs()` — extracts the OpenGrep binary from the smol
 *   binary's VFS. Returns `undefined` when the binary doesn't have OpenGrep
 *   bundled.
 */

import { getSmolVfs } from '../../exe/smol/vfs.mjs'

export const OPENGREP_VFS_KEY = 'opengrep'

export async function opengrepFromVfs() {
  const vfs = getSmolVfs()
  if (!vfs) {
    return undefined
  }
  /* c8 ignore start - smol Node binary only. */
  if (!vfs.has(OPENGREP_VFS_KEY)) {
    return undefined
  }
  const realPath = await vfs.extract(OPENGREP_VFS_KEY)
  return {
    path: realPath,
    source: 'vfs',
  }
  /* c8 ignore stop */
}
