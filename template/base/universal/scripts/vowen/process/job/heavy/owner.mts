import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const readHeavyJobTable = promisify(execFile)
const PROCESS_TABLE_TIMEOUT_MS = 5000
const PROCESS_TABLE_MAX_BYTES = 4 * 1024 * 1024

export interface HeavyJobOwner {
  readonly pid: number
  readonly token: string
  readonly job: string
  readonly root: string
}

export interface HeavyJobProcess {
  readonly pid: number
  readonly ppid: number
}

export function parseHeavyJobOwner(value: unknown): HeavyJobOwner | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const owner = value as Partial<HeavyJobOwner>
  if (
    !Number.isSafeInteger(owner.pid) ||
    (owner.pid ?? 0) <= 1 ||
    typeof owner.token !== 'string' ||
    !/^[a-f\d]{32}$/.test(owner.token) ||
    typeof owner.job !== 'string' ||
    typeof owner.root !== 'string'
  ) {
    return undefined
  }
  return owner as HeavyJobOwner
}

export function isHeavyJobAncestor(
  owner: number,
  pid: number,
  rows: readonly HeavyJobProcess[],
): boolean {
  const parents = new Map(rows.map(row => [row.pid, row.ppid]))
  const seen = new Set<number>()
  while (pid > 1 && !seen.has(pid)) {
    if (pid === owner) {
      return true
    }
    seen.add(pid)
    pid = parents.get(pid) ?? 0
  }
  return false
}

export async function readHeavyJobProcesses(): Promise<HeavyJobProcess[]> {
  const windows = isWin32()
  const result = await readHeavyJobTable(
    windows ? 'powershell.exe' : 'ps',
    windows
      ? [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress',
        ]
      : ['-Ao', 'pid=,ppid='],
    {
      encoding: 'utf8',
      timeout: PROCESS_TABLE_TIMEOUT_MS,
      maxBuffer: PROCESS_TABLE_MAX_BYTES,
    },
  )
  const output = String(result.stdout ?? '')
  if (windows) {
    const value: unknown = JSON.parse(output)
    if (!Array.isArray(value)) {
      throw new Error(
        'Cannot verify heavy job process ancestry. Retry after the process inspector recovers.',
      )
    }
    return value.map(row => ({
      __proto__: null,
      pid: Number(row.ProcessId),
      ppid: Number(row.ParentProcessId),
    }))
  }
  return output
    .trim()
    .split(/\r?\n/)
    .map(line => {
      const { 0: pid, 1: ppid } = line.trim().split(/\s+/).map(Number)
      return { __proto__: null, pid: pid ?? 0, ppid: ppid ?? 0 }
    })
}

export function isHeavyJobProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}
