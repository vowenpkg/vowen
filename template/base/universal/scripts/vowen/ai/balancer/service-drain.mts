import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { readBalancerRefreshHealth } from './refresh-state.mts'

export function proxyProcessState(pid: number): string | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 1) {
    return undefined
  }
  const result = spawnSync('ps', ['-p', String(pid), '-o', 'stat='], {
    encoding: 'utf8',
  })
  if (
    result.error ||
    result.signal ||
    (result.status !== 0 && result.status !== 1)
  ) {
    return undefined
  }
  const state = result.stdout.trim()
  if (result.status === 1) {
    return state === '' ? '' : undefined
  }
  return /^[RSDTtZXIWU][A-Za-z+<>-]*$/.test(state) ? state : undefined
}

export async function retireProxyGracefully(
  pid: number,
  options?: { timeoutMs?: number | undefined } | undefined,
): Promise<boolean> {
  const opts = { __proto__: null, ...options } as typeof options
  const timeoutMs = opts?.timeoutMs ?? 60_000
  const initial = proxyProcessState(pid)
  if (initial === undefined) {
    return false
  }
  if (!initial || initial.startsWith('Z')) {
    return true
  }
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    return false
  }
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const state = proxyProcessState(pid)
    if (state === undefined) {
      return false
    }
    if (!state || state.startsWith('Z')) {
      return true
    }
    if (Date.now() >= deadline) {
      return false
    }
    await delay(Math.min(100, Math.max(0, deadline - Date.now())))
  }
}

export async function verifyProxyIdentity(
  pid: number,
  config: { script: string; port: number },
): Promise<boolean> {
  const opts = { __proto__: null, ...config } as typeof config
  if (!Number.isSafeInteger(pid) || pid <= 1) {
    return false
  }
  const health = await readBalancerRefreshHealth({ port: opts.port })
  if (health?.pid !== pid) {
    return false
  }
  const result = spawnSync('ps', ['-p', String(pid), '-o', 'command='], {
    encoding: 'utf8',
  })
  if (result.error || result.signal || result.status !== 0) {
    return false
  }
  const expected = `${process.execPath} ${opts.script}`
  const command = result.stdout.trim()
  return command === expected || command.startsWith(`${expected} `)
}
