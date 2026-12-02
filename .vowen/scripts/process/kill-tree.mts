import { spawnSync } from 'node:child_process'
import process from 'node:process'

import type { ChildProcess } from 'node:child_process'

export interface KillProcessTreeOptions {
  detached?: boolean | undefined
  signal?: NodeJS.Signals | number | undefined
}

export function collectDescendantPids(
  pid: number,
  parents: ReadonlyMap<number, number>,
): number[] {
  const children = new Map<number, number[]>()
  for (const [childPid, parentPid] of parents) {
    const siblings = children.get(parentPid) ?? []
    siblings.push(childPid)
    children.set(parentPid, siblings)
  }
  const result: number[] = []
  const seen = new Set([pid])
  const queue = [pid]
  while (queue.length) {
    const parentPid = queue.shift()!
    for (const childPid of children.get(parentPid) ?? []) {
      if (!seen.has(childPid)) {
        seen.add(childPid)
        result.push(childPid)
        queue.push(childPid)
      }
    }
  }
  return result
}

function readParentMap(): Map<number, number> {
  const result = spawnSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' })
  const parents = new Map<number, number>()
  if (result.status !== 0 || typeof result.stdout !== 'string') {
    return parents
  }
  for (const line of result.stdout.split(/\r?\n/u)) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line)
    if (match) {
      parents.set(Number(match[1]), Number(match[2]))
    }
  }
  return parents
}

function resolvePid(target: number | ChildProcess): number | undefined {
  if (typeof target === 'number') {
    return Number.isInteger(target) && target > 1 ? target : undefined
  }
  if (target.exitCode !== null || target.signalCode !== null) {
    return undefined
  }
  return typeof target.pid === 'number' && target.pid > 1
    ? target.pid
    : undefined
}

/**
 * Best-effort process-tree termination; cleanup errors never mask the caller.
 */
export function killProcessTree(
  target: number | ChildProcess,
  options?: KillProcessTreeOptions | undefined,
): boolean {
  const pid = resolvePid(target)
  if (pid === undefined) {
    return false
  }
  const { detached = true, signal = 'SIGTERM' } = options ?? {}
  try {
    if (process.platform === 'win32') {
      return (
        spawnSync('taskkill', ['/T', '/F', '/pid', String(pid)], {
          stdio: 'ignore',
        }).status === 0
      )
    }
    if (detached) {
      process.kill(-pid, signal)
      return true
    }
    for (const childPid of collectDescendantPids(pid, readParentMap())) {
      try {
        process.kill(childPid, signal)
      } catch {
        // The child may already have exited or be owned by another user.
      }
    }
    process.kill(pid, signal)
    return true
  } catch {
    return false
  }
}
