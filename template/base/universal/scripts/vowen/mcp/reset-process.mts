import { joinAnd } from '@fleet/lib-stable/arrays/join'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'

import { getScriptLogger } from '../process/script-output.mts'

// oxlint-disable-next-line keel/prefer-async-spawn -- recovery tool
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

const logger = getScriptLogger()
const WILDCARD_LISTEN_HOSTS = new Set(['[::]', '[::0]', '*', '0.0.0.0'])

export interface ProcessEntry {
  command: string
  pid: number
  ppid: number
  startedAt: string
}

export interface ProcessRelation {
  pid: number
  ppid: number
}

export interface ListenEndpoint {
  address: string
  port: number
}

export function parseProcessTable(out: string): ProcessEntry[] {
  const parsed: ProcessEntry[] = []
  const lines = out.split(/\r?\n/)
  // pid, ppid, five lstart fields, then the complete command line.
  const rowRegExp =
    /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const match = lines[i]!.match(rowRegExp)
    if (!match) {
      continue
    }
    parsed.push({
      command: match[4]!,
      pid: Number(match[1]),
      ppid: Number(match[2]),
      startedAt: match[3]!,
    })
  }
  return parsed
}

export function collectAncestorPids(
  entries: readonly ProcessRelation[],
  startPid: number,
): Set<number> {
  const parentByPid = new Map<number, number>()
  for (let i = 0, { length } = entries; i < length; i += 1) {
    parentByPid.set(entries[i]!.pid, entries[i]!.ppid)
  }
  const ancestors = new Set<number>()
  let pid: number | undefined = startPid
  while (pid !== undefined && pid > 0 && !ancestors.has(pid)) {
    ancestors.add(pid)
    pid = parentByPid.get(pid)
  }
  return ancestors
}

export function collectWithDescendants(
  entries: readonly ProcessRelation[],
  roots: ReadonlySet<number>,
): Set<number> {
  const childrenByPpid = new Map<number, number[]>()
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    const siblings = childrenByPpid.get(entry.ppid)
    if (siblings) {
      siblings.push(entry.pid)
    } else {
      childrenByPpid.set(entry.ppid, [entry.pid])
    }
  }
  const collected = new Set<number>(roots)
  const queue = [...roots]
  while (queue.length > 0) {
    const pid = queue.pop()!
    const children = childrenByPpid.get(pid) ?? []
    for (let i = 0, { length } = children; i < length; i += 1) {
      const child = children[i]!
      if (!collected.has(child)) {
        collected.add(child)
        queue.push(child)
      }
    }
  }
  return collected
}

export function parseLsofFields(out: string): Map<number, string[]> {
  const valuesByPid = new Map<number, string[]>()
  let currentPid: number | undefined
  const lines = out.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (line.startsWith('p')) {
      const rawPid = line.slice(1)
      currentPid = Number(rawPid)
      if (
        String(currentPid) !== rawPid ||
        !Number.isSafeInteger(currentPid) ||
        currentPid < 1
      ) {
        throw new Error(
          `Could not parse MCP process details from lsof. The p record was ${JSON.stringify(line)}; expected a positive integer pid. Check lsof compatibility and retry.`,
        )
      }
      if (!valuesByPid.has(currentPid)) {
        valuesByPid.set(currentPid, [])
      }
    } else if (line.startsWith('n')) {
      if (currentPid === undefined || line.length === 1) {
        throw new Error(
          `Could not parse MCP process details from lsof. The n record was ${JSON.stringify(line)}; expected a value after a valid p record. Check lsof compatibility and retry.`,
        )
      }
      valuesByPid.get(currentPid)!.push(line.slice(1))
    }
  }
  return valuesByPid
}

export function parseListenPort(address: string): number | undefined {
  const port = Number(address.slice(address.lastIndexOf(':') + 1))
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : undefined
}

function isEmptyNoMatchResult(
  status: number | null,
  stdout: string,
  stderr: string,
): boolean {
  return status === 1 && !stdout && !stderr
}

function runForStdout(
  command: string,
  args: string[],
  options: { allowNoMatches?: boolean | undefined } = {},
): string {
  const result = spawnSync(command, args, { stdioString: true })
  const stdout =
    typeof result.stdout === 'string'
      ? result.stdout
      : String(result.stdout ?? '')
  const stderr =
    typeof result.stderr === 'string'
      ? result.stderr
      : String(result.stderr ?? '')
  if (result.error) {
    const error = result.error as NodeJS.ErrnoException
    throw new Error(
      `Could not inspect MCP processes with ${command}. The command failed with ${error.code ?? error.message}; expected a diagnostic result. Fix ${command} availability and retry.`,
    )
  }
  if (result.status === 0) {
    if (stdout.length === 0) {
      throw new Error(
        `Could not inspect MCP processes with ${command}. The command returned empty output; expected structured diagnostic records. Fix the diagnostic command and retry.`,
      )
    }
    return stdout
  }
  if (
    options.allowNoMatches &&
    isEmptyNoMatchResult(result.status, stdout, stderr)
  ) {
    return ''
  }
  throw new Error(
    `Could not inspect MCP processes with ${command}. The command returned status ${result.status ?? 'unknown'}; expected ${options.allowNoMatches ? '0 or an empty status 1' : '0'}. Fix the diagnostic command and retry.`,
  )
}

export function readProcessTable(): ProcessEntry[] {
  const out = runForStdout('ps', ['-axww', '-o', 'pid=,ppid=,lstart=,command='])
  const entries = parseProcessTable(out)
  if (entries.length === 0) {
    throw new Error(
      'Could not parse the MCP process table from ps. The command returned no recognized rows; expected pid, ppid, start time, and command fields. Check ps compatibility and retry.',
    )
  }
  return entries
}

function parseDiagnosticLsofFields(out: string): Map<number, string[]> {
  const fields = parseLsofFields(out)
  if (out.length > 0 && fields.size === 0) {
    throw new Error(
      'Could not parse MCP process details from lsof. The command returned no recognized fields; expected p and n records. Check lsof compatibility and retry.',
    )
  }
  return fields
}

function runLsofForFields(args: string[]): Map<number, string[]> {
  return parseDiagnosticLsofFields(
    runForStdout('lsof', args, { allowNoMatches: true }),
  )
}

export function readCwds(pids: readonly number[]): Map<number, string[]> {
  if (pids.length === 0) {
    return new Map()
  }
  return runLsofForFields(['-a', '-p', pids.join(','), '-d', 'cwd', '-F', 'pn'])
}

export function readListenEndpoints(
  pids: readonly number[],
): Map<number, ListenEndpoint[]> {
  if (pids.length === 0) {
    return new Map()
  }
  const fields = runLsofForFields([
    '-a',
    '-p',
    pids.join(','),
    '-iTCP',
    '-sTCP:LISTEN',
    '-P',
    '-n',
    '-F',
    'pn',
  ])
  const endpointsByPid = new Map<number, ListenEndpoint[]>()
  for (const [pid, addresses] of fields) {
    const endpoints: ListenEndpoint[] = []
    for (let i = 0, { length } = addresses; i < length; i += 1) {
      const address = addresses[i]!
      const port = parseListenPort(address)
      if (port === undefined) {
        throw new Error(
          `Could not parse an MCP listen endpoint from lsof. The address was ${JSON.stringify(address)}; expected a host and port from 1 through 65535. Check lsof compatibility and retry.`,
        )
      }
      endpoints.push({ address, port })
    }
    if (endpoints.length > 0) {
      endpointsByPid.set(pid, endpoints)
    }
  }
  return endpointsByPid
}

function listenersOnEndpoint(endpoint: ListenEndpoint): number[] {
  const fields = runLsofForFields([
    `-iTCP:${endpoint.port}`,
    '-sTCP:LISTEN',
    '-P',
    '-n',
    '-F',
    'pn',
  ])
  const holders: number[] = []
  for (const [pid, addresses] of fields) {
    if (
      addresses.some(address =>
        listenAddressesConflict(endpoint.address, address),
      )
    ) {
      holders.push(pid)
    }
  }
  return holders
}

function listenAddressesConflict(left: string, right: string): boolean {
  const leftHost = left.slice(0, left.lastIndexOf(':'))
  const rightHost = right.slice(0, right.lastIndexOf(':'))
  return (
    left === right ||
    WILDCARD_LISTEN_HOSTS.has(leftHost) ||
    WILDCARD_LISTEN_HOSTS.has(rightHost)
  )
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
      return false
    }
    throw error
  }
}

function trySignal(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw error
    }
  }
}

function sameProcess(left: ProcessEntry, right: ProcessEntry): boolean {
  return (
    left.pid === right.pid &&
    left.ppid === right.ppid &&
    left.startedAt === right.startedAt &&
    left.command === right.command
  )
}

function revalidateProcesses(
  captured: readonly ProcessEntry[],
  options: { reportChanged?: boolean | undefined } = {},
): ProcessEntry[] {
  if (captured.length === 0) {
    return []
  }
  const currentByPid = new Map(
    readProcessTable().map(entry => [entry.pid, entry] as const),
  )
  const valid: ProcessEntry[] = []
  for (let i = 0, { length } = captured; i < length; i += 1) {
    const entry = captured[i]!
    const current = currentByPid.get(entry.pid)
    if (current && sameProcess(entry, current)) {
      valid.push(entry)
    } else if (current && options.reportChanged) {
      logger.warn(
        `Skipping reused pid ${entry.pid}; its process identity changed.`,
      )
    }
  }
  return valid
}

export async function killProcesses(
  captured: readonly ProcessEntry[],
): Promise<number[]> {
  const termTargets = revalidateProcesses(captured, { reportChanged: true })
  for (let i = 0, { length } = termTargets; i < length; i += 1) {
    trySignal(termTargets[i]!.pid, 'SIGTERM')
  }
  const deadline = Date.now() + 5000
  let survivors = revalidateProcesses(captured, {
    reportChanged: true,
  }).filter(entry => isAlive(entry.pid))
  while (survivors.length > 0 && Date.now() < deadline) {
    await sleep(250)
    survivors = revalidateProcesses(survivors, {
      reportChanged: true,
    }).filter(entry => isAlive(entry.pid))
  }
  const killTargets = revalidateProcesses(survivors, { reportChanged: true })
  if (killTargets.length === 0) {
    return []
  }
  for (let i = 0, { length } = killTargets; i < length; i += 1) {
    trySignal(killTargets[i]!.pid, 'SIGKILL')
  }
  await sleep(500)
  return revalidateProcesses(killTargets)
    .filter(entry => isAlive(entry.pid))
    .map(entry => entry.pid)
}

export function verifyReleasedEndpoints(
  endpoints: readonly ListenEndpoint[],
): void {
  for (let i = 0, { length } = endpoints; i < length; i += 1) {
    const endpoint = endpoints[i]!
    const holders = listenersOnEndpoint(endpoint)
    if (holders.length > 0) {
      throw new Error(
        `Could not free listen address ${endpoint.address}. It is held by pid(s) ${joinAnd(holders.map(String))}; expected no listener. Stop only the owning process, then retry.`,
      )
    }
    logger.success(`Listen address ${endpoint.address} is free.`)
  }
}
