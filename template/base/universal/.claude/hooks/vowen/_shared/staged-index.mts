import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { spawnTimeoutMs } from './spawn-timeout.mts'

/**
 * Every path in `repoDir`'s index, or an empty list when git cannot answer.
 *
 * NUL-separated so a path carrying a newline survives. A guard that read the
 * newline form would see one such path as two, and neither half names a file,
 * so the guard silently stops recognizing it.
 *
 * An empty list on failure is deliberate: these are advisory reads inside a
 * guard, and a git that cannot answer must not take the tool call down with it.
 */
export function listStagedFiles(repoDir: string): string[] {
  const result = spawnSync('git', ['diff', '--cached', '--name-only', '-z'], {
    cwd: repoDir,
    timeout: spawnTimeoutMs(5000),
  })
  if (result.status !== 0) {
    return []
  }
  return String(result.stdout ?? '')
    .split('\0')
    .filter(Boolean)
}
