/**
 * @file Dependency-free cleanup for trust files owned by one bootstrap call.
 */

import { lstatSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

/**
 * @param {string | undefined} directory
 * @param {{
 *   allowedDirectoryRoot?: string | undefined
 *   inheritedDirectory?: string | undefined
 * }} [options]
 *
 * @returns {void}
 */
export function cleanupRuntimeTlsTrust(directory, options = {}) {
  const { allowedDirectoryRoot, inheritedDirectory } = options
  if (!directory || directory === inheritedDirectory) {
    return
  }
  if (
    realpathSync(path.dirname(directory)) !==
      realpathSync(allowedDirectoryRoot ?? os.tmpdir()) ||
    !/^vowen-tls-runtime-[A-Za-z0-9]+$/.test(path.basename(directory))
  ) {
    throw new Error('TLS bootstrap cleanup refused an unowned directory.')
  }
  const info = lstatSync(directory)
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (process.platform !== 'win32' && (info.mode & 0o077) !== 0)
  ) {
    throw new Error('TLS bootstrap cleanup requires a private real directory.')
  }
  // oxlint-disable-next-line vowen/prefer-safe-delete -- dep-0 bootstrap
  rmSync(directory, { recursive: true, force: true })
}
