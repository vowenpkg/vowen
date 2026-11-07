import { existsSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import {
  claimState,
  claimStoreRoot,
  listActorClaims,
} from '../../../.claude/hooks/vowen/_shared/claims.mts'

import { activeRunsDir } from './active-run-marker.mts'
import { sampleHostMemory } from './memory/host.mts'
import { parseResourceDescriptorEvidence } from './resource-descriptors.mts'
import {
  MAX_RESOURCE_PROBE_COUNT,
  MAX_RESOURCE_PROCESS_COUNT,
} from './resource-types.mts'

import type {
  ResourceClaims,
  ResourceDescriptorProbe,
  ResourceInventory,
  ResourceProcess,
  ResourceRole,
} from './resource-types.mts'

export { parseResourceDescriptorEvidence }

const MAX_RESOURCE_INSPECTION_COMMAND_TIMEOUT_MS = 5000
export { MAX_RESOURCE_PROCESS_COUNT, MAX_RESOURCE_PROBE_COUNT }
const SAFE_NODE_RUNTIME_FLAGS = new Set([
  '--enable-source-maps',
  '--no-deprecation',
  '--no-warnings',
  '--preserve-symlinks',
  '--preserve-symlinks-main',
  '--trace-uncaught',
  '--trace-warnings',
])

interface CommandRead {
  output: string | undefined
  failure: string | undefined
}

export interface ResourceProcessTableResult {
  readonly malformedRows: number
  readonly processes: ResourceProcess[]
  readonly rowCount: number
}

function isValidProcessNumbers(
  pid: number,
  ppid: number,
  uid: number,
  rssKb: number,
): boolean {
  const values = [pid, ppid, uid, rssKb]
  return (
    values.every(Number.isSafeInteger) &&
    pid >= 0 &&
    ppid >= 0 &&
    // Darwin ps prints signed 32-bit UIDs for users such as nobody (-2).
    uid >= -2_147_483_648 &&
    // Other ps implementations expose the full unsigned 32-bit UID range.
    uid <= 4_294_967_295 &&
    rssKb >= 0
  )
}

function parseElapsedMs(value: string): number | undefined {
  const parts = value.trim().split(/[-:]/).map(Number)
  const hasDaySeparator = value.includes('-')
  if (
    parts.some(part => !Number.isSafeInteger(part) || part < 0) ||
    hasDaySeparator !== (parts.length === 4)
  ) {
    return undefined
  }
  const fields =
    parts.length === 2
      ? [0, 0, parts[0]!, parts[1]!]
      : parts.length === 3
        ? [0, parts[0]!, parts[1]!, parts[2]!]
        : parts.length === 4
          ? parts
          : []
  if (
    fields.length !== 4 ||
    fields[1]! > 23 ||
    fields[2]! > 59 ||
    fields[3]! > 59
  ) {
    return undefined
  }
  const milliseconds =
    (((fields[0]! * 24 + fields[1]!) * 60 + fields[2]!) * 60 + fields[3]!) *
    1000
  return Number.isSafeInteger(milliseconds) ? milliseconds : undefined
}

function parseResourceProcessRow(line: string): ResourceProcess | undefined {
  const match = line.match(
    // Fixed ps columns, five lstart fields, then the unmodified command.
    /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/,
  )
  if (!match) {
    return undefined
  }
  const [, pid, ppid, uid, state, elapsed, rssKb, tty, startId, command] = match
  const processId = Number(pid)
  const parentId = Number(ppid)
  const userId = Number(uid)
  const residentKb = Number(rssKb)
  const ageMs = elapsed ? parseElapsedMs(elapsed) : undefined
  const required = [
    pid,
    ppid,
    uid,
    state,
    elapsed,
    rssKb,
    tty,
    startId,
    command,
  ]
  if (
    required.some(value => !value) ||
    !isValidProcessNumbers(processId, parentId, userId, residentKb) ||
    ageMs === undefined
  ) {
    return undefined
  }
  return {
    ageMs,
    command: command!,
    pid: processId,
    ppid: parentId,
    rssKb: residentKb,
    startId: startId!,
    state: state!,
    tty: tty!,
    uid: userId,
  }
}

function probeResourceDescriptors(
  candidates: readonly ResourceProcess[],
  deadline: number | undefined,
): {
  cwds: Map<number, string>
  descriptors: Map<number, ResourceDescriptorProbe>
  failures: string[]
} {
  const cwds = new Map<number, string>()
  const descriptors = new Map<number, ResourceDescriptorProbe>()
  const failures: string[] = []
  for (
    let offset = 0;
    offset < candidates.length;
    offset += MAX_RESOURCE_PROBE_COUNT
  ) {
    if (deadline !== undefined && Date.now() >= deadline) {
      break
    }
    const batch = candidates.slice(offset, offset + MAX_RESOURCE_PROBE_COUNT)
    const result = readCommand(
      'lsof',
      ['-a', '-p', batch.map(entry => entry.pid).join(','), '-F', 'pftn'],
      deadline,
    )
    if (result.failure) {
      failures.push(result.failure)
      continue
    }
    const evidence = parseResourceDescriptorEvidence(result.output ?? '')
    for (const [pid, cwd] of evidence.cwds) {
      cwds.set(pid, cwd)
    }
    for (const [pid, descriptor] of evidence.descriptors) {
      descriptors.set(pid, descriptor)
    }
  }
  return { cwds, descriptors, failures }
}

function readActiveRuns(): { ok: boolean; pids: Set<number> } {
  try {
    const directory = activeRunsDir(os.homedir())
    if (!existsSync(directory)) {
      return { ok: true, pids: new Set() }
    }
    const pids = new Set<number>()
    for (const name of readdirSync(directory)) {
      const pid = Number(name)
      if (Number.isSafeInteger(pid) && pid > 1) {
        try {
          process.kill(pid, 0)
          pids.add(pid)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
            return { ok: false, pids: new Set() }
          }
        }
      }
    }
    return { ok: true, pids }
  } catch {
    return { ok: false, pids: new Set() }
  }
}

export function readResourceClaimStore(directory: string): {
  errors: string[]
  paths: string[]
} {
  try {
    const paths: string[] = []
    for (const actor of listActorClaims(directory)) {
      if (
        claimState(actor, { now: Date.now(), selfActorId: undefined }) ===
        'abandoned'
      ) {
        continue
      }
      for (const claim of actor.claims) {
        paths.push(claim.path)
      }
    }
    return { errors: [], paths }
  } catch {
    return { errors: ['claim data unavailable'], paths: [] }
  }
}

function readClaims(roots: readonly string[]): ResourceClaims {
  const stores = new Set(roots.map(root => claimStoreRoot(root)))
  stores.add(claimStoreRoot(undefined))
  const paths: string[] = []
  const errors: string[] = []
  for (const directory of stores) {
    const result = readResourceClaimStore(directory)
    paths.push(...result.paths)
    errors.push(...result.errors)
  }
  return { ok: errors.length === 0, paths }
}

function readCommand(
  command: string,
  args: string[],
  deadline?: number | undefined,
): CommandRead {
  const timeout =
    deadline === undefined
      ? MAX_RESOURCE_INSPECTION_COMMAND_TIMEOUT_MS
      : Math.max(
          1,
          Math.min(
            MAX_RESOURCE_INSPECTION_COMMAND_TIMEOUT_MS,
            deadline - Date.now(),
          ),
        )
  const result = spawnSync(command, args, { stdioString: true, timeout })
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code
    return {
      failure: typeof code === 'string' ? `spawn error ${code}` : 'spawn error',
      output: undefined,
    }
  }
  if (result.status !== 0) {
    return {
      failure: result.signal
        ? `terminated by ${result.signal}`
        : `exit status ${String(result.status)}`,
      output: undefined,
    }
  }
  if (typeof result.stdout !== 'string') {
    return { failure: 'stdout unavailable', output: undefined }
  }
  return { failure: undefined, output: result.stdout }
}

function resourceInventoryErrors(config: {
  activeRunsOk: boolean
  descriptorFailures: readonly string[]
  malformedRows: number
  tableFailure: string | undefined
}): string[] {
  const { activeRunsOk, descriptorFailures, malformedRows, tableFailure } =
    config
  const errors: string[] = []
  if (tableFailure) {
    errors.push(`process table unavailable (${tableFailure})`)
  }
  if (descriptorFailures.length) {
    errors.push(
      `descriptor probe unavailable (${descriptorFailures.join('; ')})`,
    )
  }
  if (malformedRows > 0) {
    errors.push(`process table contained ${malformedRows} malformed rows`)
  }
  if (!activeRunsOk) {
    errors.push('active runs unavailable')
  }
  return errors
}

export function parseResourceProcessTable(out: string): ResourceProcess[] {
  return parseResourceProcessTableResult(out).processes
}

export function parseResourceProcessTableResult(
  out: string,
): ResourceProcessTableResult {
  const rows: ResourceProcess[] = []
  let malformedRows = 0
  const lines = out.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (!line.trim()) {
      continue
    }
    const entry = parseResourceProcessRow(line)
    if (!entry) {
      malformedRows += 1
      continue
    }
    rows.push(entry)
  }
  return {
    malformedRows,
    processes: rows,
    rowCount: lines.filter(line => line.trim().length > 0).length,
  }
}

export function readResourceInventory(
  repoRoot: string,
  options: { deadline?: number | undefined } = {},
): ResourceInventory {
  const { deadline } = options
  const tableRead = readCommand(
    'ps',
    ['-axww', '-o', 'pid=,ppid=,uid=,state=,etime=,rss=,tty=,lstart=,command='],
    deadline,
  )
  const table = tableRead.output
  const parsedTable = table
    ? parseResourceProcessTableResult(table)
    : { malformedRows: 0, processes: [], rowCount: 0 }
  const all = parsedTable.processes
  const parsed = all.slice(0, MAX_RESOURCE_PROCESS_COUNT)
  const candidates = parsed
    .filter(entry => resourceRoleForProcess(entry) !== 'unknown')
    .toSorted((left, right) => right.rssKb - left.rssKb || left.pid - right.pid)
  const evidence = probeResourceDescriptors(candidates, deadline)
  const activeRuns = readActiveRuns()
  const processes = parsed.map(entry => ({
    ...entry,
    ...(evidence.cwds.has(entry.pid)
      ? { cwd: evidence.cwds.get(entry.pid) }
      : {}),
  }))
  const claimRead = readClaims([
    repoRoot,
    ...processes.flatMap(entry => (entry.cwd ? [entry.cwd] : [])),
  ])
  const errors = resourceInventoryErrors({
    activeRunsOk: activeRuns.ok,
    descriptorFailures: evidence.failures,
    malformedRows: parsedTable.malformedRows,
    tableFailure: tableRead.failure,
  })
  return {
    activeRuns: activeRuns.pids,
    activeRunsOk: activeRuns.ok,
    claims: claimRead,
    complete:
      table !== undefined &&
      parsedTable.rowCount <= MAX_RESOURCE_PROCESS_COUNT &&
      parsedTable.malformedRows === 0 &&
      (deadline === undefined || Date.now() < deadline),
    descriptors: evidence.descriptors,
    errors,
    host: sampleHostMemory({
      timeoutMs:
        deadline === undefined
          ? 1000
          : Math.max(1, Math.min(1000, deadline - Date.now())),
    }),
    processes,
    uid: typeof process.getuid === 'function' ? process.getuid() : -1,
  }
}

export function resourceRoleForProcess(entry: ResourceProcess): ResourceRole {
  const tokens = entry.command.trim().split(/\s+/)
  const executable = tokens[0] ?? ''
  if (isRackedFffExecutable(executable)) {
    return 'fff-mcp'
  }
  if (path.basename(executable) !== 'node') {
    return 'unknown'
  }
  let index = 1
  while (tokens[index]?.startsWith('-')) {
    const flag = tokens[index]!
    if (flag === '--') {
      index += 1
      break
    }
    if (!SAFE_NODE_RUNTIME_FLAGS.has(flag)) {
      return 'unknown'
    }
    index += 1
  }
  const script = tokens[index]
  if (!script || script.startsWith('-')) {
    return 'unknown'
  }
  // Match main.js below the exact chrome-devtools-mcp package path.
  const scriptSegments = script.split('/')
  const packageIndex = scriptSegments.indexOf('chrome-devtools-mcp')
  if (
    scriptSegments[scriptSegments.length - 1] === 'main.js' &&
    packageIndex !== -1 &&
    (packageIndex !== scriptSegments.length - 3 ||
      scriptSegments[packageIndex + 1] !== '')
  ) {
    // This is the exact supported chrome-devtools-mcp main entrypoint.
    return 'chrome-devtools-mcp'
  }
  return /(?:^|\/)keel-cli-single-package\/test\/unit\/core\/firewall\/child-fixture\.mts$/.test(
    script,
  )
    ? 'firewall-child-fixture'
    : 'unknown'
}

function isRackedFffExecutable(executable: string): boolean {
  const rackRoot = path.join(
    os.homedir(),
    '.vowen',
    '_keel',
    'rack',
    'fff',
  )
  const relative = path.relative(rackRoot, executable)
  const segments = relative.split(path.sep)
  const version = segments[0] ?? ''
  return (
    !path.isAbsolute(relative) &&
    segments.length === 2 &&
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) &&
    segments[1] === 'fff-mcp'
  )
}
