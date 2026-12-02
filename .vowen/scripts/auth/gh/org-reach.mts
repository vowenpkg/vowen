/**
 * @file Organization repository reachability probe for GitHub token validation.
 */

import { spawnSync } from '../../process/child-process.mts'
import { safeProcessEnv } from '../../process/safe-env.mts'

export function orgReposReachable(token: string): boolean {
  try {
    const probe = spawnSync(
      'gh',
      [
        'api',
        '--hostname',
        'github.com',
        'repos/example-org/vowen',
        '--silent',
      ],
      {
        env: { ...safeProcessEnv(), GH_TOKEN: token },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15_000,
      },
    )
    return probe.error === undefined && probe.status === 0
  } catch {
    return false
  }
}
