import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { whichLocalBin } from '../../exe/path/which.mts'
import { REPO_ROOT } from '../../paths.mts'

/**
 * Resolve Browse from an explicit override, PATH, or its documented user bin.
 */
export function resolveBrowseCliPath(): string {
  const override = process.env['VOWEN_BROWSE_BIN']
  if (override) {
    if (path.isAbsolute(override) && existsSync(override)) {
      return override
    }
    throw new Error(
      'VOWEN_BROWSE_BIN must name an installed absolute executable.',
    )
  }
  const onPath = whichLocalBin('browse', { cwd: REPO_ROOT })
  if (onPath) {
    return onPath
  }
  const userBin = path.join(os.homedir(), '.local', 'bin', 'browse')
  if (existsSync(userBin)) {
    return userBin
  }
  throw new Error(
    'Browse is not installed or is not on PATH. Install and pair Browse with Chrome, then retry.',
  )
}
