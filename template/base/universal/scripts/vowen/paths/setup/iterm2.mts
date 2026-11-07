/**
 * @file Paths and constants for the iTerm2 setup step.
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { getUserHomeDir } from '@fleet/lib-stable/paths/socket'

export const ITERM2_SPEC_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'setup',
  'iterm2',
  'config.json',
)

/**
 * Gated by Full Disk Access but NOT an app-data container: a container read
 * raises the "access data from other apps" prompt.
 */
export const FULL_DISK_ACCESS_PROBE = path.join(
  getUserHomeDir(),
  'Library',
  'Safari',
)

export const FULL_DISK_ACCESS_PANE =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'
