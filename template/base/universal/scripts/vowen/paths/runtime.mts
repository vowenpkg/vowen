import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { sharedLocalSharePath } from './util.mts'

export { getFleetStateDbPath as getKeelStateDbPath } from '@fleet/lib-stable/paths/socket'

function repoRootFromDirectory(directory: string): string | undefined {
  let cur = directory
  const root = path.parse(cur).root
  while (cur && cur !== root) {
    if (existsSync(path.join(cur, 'package.json'))) {
      return cur
    }
    const parent = path.dirname(cur)
    if (parent === cur) {
      break
    }
    cur = parent
  }
  return undefined
}

export function resolveRepoRoot(): string {
  let directories: string[]
  if (typeof process.versions['perry'] === 'string') {
    // oxlint-disable-next-line keel/no-process-cwd-in-scripts-hooks -- This defines REPO_ROOT from native runtime anchors.
    const cwd = process.cwd()
    directories = [path.dirname(path.resolve(cwd, process.execPath)), cwd]
  } else {
    directories = [path.dirname(fileURLToPath(import.meta.url))]
  }
  for (let i = 0, { length } = directories; i < length; i += 1) {
    const directory = directories[i]!
    const root = repoRootFromDirectory(directory)
    if (root) {
      return root
    }
  }
  throw new Error(
    `Could not resolve repo root. Where: ${directories.join(', ')}. ` +
      'Saw no package.json ancestor; wanted the runtime repository. ' +
      'Fix: restore the repository checkout for this runtime.',
  )
}

export const REPO_ROOT = resolveRepoRoot()
export const TOOL_CACHE_DIR = path.join(REPO_ROOT, '.cache')
export const KEEL_CACHE_DIR = path.join(TOOL_CACHE_DIR, 'keel')
export const KEEL_REPORTS_DIR = path.join(KEEL_CACHE_DIR, 'reports')
export const CLAUDE_HOME = path.join(os.homedir(), '.claude')
export const CLAUDE_ACCOUNT_CONFIG = path.join(os.homedir(), '.claude.json')
export const XDG_DATA_HOME = sharedLocalSharePath(os.homedir())
export const OPENCODE_HOME = path.join(XDG_DATA_HOME, 'opencode')
