import { safeDelete } from '@fleet/lib-stable/fs/safe'
import { httpJson } from '@fleet/lib-stable/http-request'
import path from 'node:path'
import process from 'node:process'
import { getFleetWheelhouseDir as getKeelDir } from '@fleet/lib-stable/paths/socket'
import type { BalancerUpdatePolicy } from './refresh-source.mts'

export interface BalancerRefreshHealth {
  activeRequests: number
  fingerprint: string
  instance: string
  pending: boolean
  pid: number
  policy: BalancerUpdatePolicy
  source: 'available' | 'current' | 'unavailable'
  supervised: boolean
}

export interface BalancerRefreshRequest {
  fingerprint: string
  instance: string
  pid: number
}

export function balancerRefreshRequestPath(
  instance: string,
  options: { root?: string | undefined } = {},
): string {
  const { root = getKeelDir() } = {
    __proto__: null,
    ...options,
  } as typeof options
  if (!/^[a-f0-9-]{36}$/.test(instance)) {
    throw new Error('Invalid balancer instance identifier')
  }
  return path.join(root, 'run', 'ai-balancer', `${instance}.refresh.json`)
}

export async function writeBalancerRefreshRequest(
  health: BalancerRefreshHealth,
  options: { root?: string | undefined } = {},
): Promise<void> {
  const fs = process.getBuiltinModule('node:fs').promises
  const file = balancerRefreshRequestPath(health.instance, options)
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const scratch = `${file}.${process.pid}.tmp`
  const request: BalancerRefreshRequest = {
    fingerprint: health.fingerprint,
    instance: health.instance,
    pid: health.pid,
  }
  await fs.writeFile(scratch, JSON.stringify(request), { mode: 0o600 })
  await fs.rename(scratch, file)
}

export async function hasBalancerRefreshRequest(
  health: BalancerRefreshHealth,
  options: { root?: string | undefined } = {},
): Promise<boolean> {
  const fs = process.getBuiltinModule('node:fs').promises
  const file = balancerRefreshRequestPath(health.instance, options)
  try {
    const request = JSON.parse(
      await fs.readFile(file, 'utf8'),
    ) as BalancerRefreshRequest
    return (
      request.instance === health.instance &&
      request.pid === health.pid &&
      request.fingerprint === health.fingerprint
    )
  } catch {
    return false
  }
}

export async function clearBalancerRefreshRequest(
  instance: string,
  options: { root?: string | undefined } = {},
): Promise<void> {
  await safeDelete(balancerRefreshRequestPath(instance, options))
}

export async function readBalancerRefreshHealth(
  options: { port?: number | undefined } = {},
): Promise<BalancerRefreshHealth | undefined> {
  const { port = 7778 } = { __proto__: null, ...options } as typeof options
  try {
    const body = await httpJson<{
      refresh?: BalancerRefreshHealth | undefined
    }>(`http://localhost:${port}/health`, {
      signal: AbortSignal.timeout(2000),
      maxRedirects: 0,
    })
    const refresh = body.refresh
    if (
      !refresh ||
      !/^[a-f0-9-]{36}$/.test(refresh.instance) ||
      !/^[a-f0-9]{64}$/.test(refresh.fingerprint)
    ) {
      return undefined
    }
    if (
      !Number.isSafeInteger(refresh.pid) ||
      refresh.pid <= 0 ||
      typeof refresh.pending !== 'boolean' ||
      typeof refresh.supervised !== 'boolean'
    ) {
      return undefined
    }
    return refresh
  } catch {
    return undefined
  }
}
