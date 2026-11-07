import { setTimeout as delay } from 'node:timers/promises'
import {
  readBalancerRefreshHealth,
  writeBalancerRefreshRequest,
} from './refresh-state.mts'
import type { BalancerRefreshHealth } from './refresh-state.mts'

export interface BalancerRefreshResult {
  status: 'pending' | 'refreshed' | 'unavailable'
  message: string
}

export async function requestBalancerRefresh(config: {
  supervised: (pid: number) => Promise<boolean>
  read?: (() => Promise<BalancerRefreshHealth | undefined>) | undefined
  write?: ((health: BalancerRefreshHealth) => Promise<void>) | undefined
  waitMs?: number | undefined
  pollMs?: number | undefined
}): Promise<BalancerRefreshResult> {
  const read = config.read ?? readBalancerRefreshHealth
  const before = await read()
  if (!before) {
    return {
      status: 'unavailable',
      message:
        'The running balancer does not advertise safe refresh. Install the updated service when active sessions are finished.',
    }
  }
  if (!before.supervised || !(await config.supervised(before.pid))) {
    return {
      status: 'unavailable',
      message:
        'The running balancer is not owned by an active supervisor. Install its service before requesting a refresh.',
    }
  }
  await (config.write ?? writeBalancerRefreshRequest)(before)
  const deadline = Date.now() + (config.waitMs ?? 70_000)
  while (Date.now() < deadline) {
    await delay(config.pollMs ?? 500)
    const after = await read()
    if (
      after &&
      after.instance !== before.instance &&
      after.source === 'current' &&
      !after.pending &&
      after.supervised &&
      (await config.supervised(after.pid))
    ) {
      return {
        status: 'refreshed',
        message: `AI balancer refreshed; the replacement process ${after.pid} loaded and answered health.`,
      }
    }
  }
  return {
    status: 'pending',
    message:
      'Refresh requested; waiting for stable source files, active requests to finish, and a healthy replacement. No active stream was terminated.',
  }
}
