#!/usr/bin/env node

import os from 'node:os'
import process from 'node:process'

import { bashGuard, block, defineHook, runHook } from '../_shared/guard.mts'
import { commandsFor } from '../_shared/shell/command.mts'
import { spawnTimeoutMs } from '../_shared/spawn-timeout.mts'
import {
  evaluateHostMemory,
  formatGigabytes,
  hostMemoryStatus,
  sampleHostMemory,
} from '../../../../../../.vowen/scripts/process/memory/host.mts'
import { spawnSync } from '../_shared/child-process.mts'

import type { GuardResult } from '../_shared/guard.mts'
import { bypassPhrasesFor } from '../_shared/bypass.mts'
import { operatorBypassPresent } from '../_shared/transcript.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import type { HostMemorySnapshot } from '../../../../../../.vowen/scripts/process/memory/host.mts'

const GIB = 1024 ** 3

export const RESIDENT_HARD_CEILING_BYTES = 24 * GIB

const HUNGRY_PNPM_SCRIPTS: ReadonlySet<string> = new Set([
  'build',
  'check',
  'cover',
  'preflight',
  'test',
  'type',
])

const HUNGRY_BINARIES: readonly string[] = ['rolldown', 'tsc', 'tsgo', 'vitest']

const AGENT_ROOT_COMMANDS: ReadonlySet<string> = new Set([
  'claude',
  'codex',
  'opencode',
])

const INSPECTION_FLAGS: ReadonlySet<string> = new Set([
  '--describe',
  '--help',
  '--version',
  '-h',
])

const GIT_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  '--git-dir',
  '--namespace',
  '--work-tree',
  '-C',
  '-c',
])

const PNPM_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  '--config-dir',
  '--dir',
  '--filter',
  '--filter-prod',
  '--reporter',
  '-C',
  '-F',
])

const PNPM_EXEC_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  '--package',
  '-p',
])

const NO_VALUE_OPTIONS: ReadonlySet<string> = new Set()

export interface ProcessSample {
  readonly command: string
  readonly pid: number
  readonly rssBytes: number
}

export interface ProcessRow extends ProcessSample {
  readonly ppid: number
}

export interface ProcessScope {
  readonly label: string
  readonly samples: readonly ProcessSample[]
}

export interface MemoryPressureOptions {
  readonly host?: HostMemorySnapshot | undefined
  readonly hostSample?: (() => HostMemorySnapshot) | undefined
  readonly residentCeilingBytes?: number | undefined
  readonly sample?: (() => readonly ProcessSample[]) | undefined
  readonly scopeSample?: (() => ProcessScope) | undefined
}

export function residentBytes(samples: readonly ProcessSample[]): number {
  let total = 0
  for (let index = 0; index < samples.length; index += 1) {
    total += samples[index]!.rssBytes
  }
  return total
}

export function defaultResidentCeilingBytes(
  physicalMemoryBytes = os.totalmem(),
): number {
  return Math.min(
    RESIDENT_HARD_CEILING_BYTES,
    Math.floor(physicalMemoryBytes * (2 / 3)),
  )
}

function isInspection(args: readonly string[]): boolean {
  return args.some(argument => INSPECTION_FLAGS.has(argument))
}

function firstArgumentIndex(
  args: readonly string[],
  valueOptions: ReadonlySet<string>,
): number | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!
    if (argument === '--') {
      return index + 1 < args.length ? index + 1 : undefined
    }
    if (argument.startsWith('--') && argument.includes('=')) {
      continue
    }
    if (valueOptions.has(argument)) {
      index += 1
      continue
    }
    if (argument.startsWith('-')) {
      continue
    }
    return index
  }
  return undefined
}

function firstArgument(
  args: readonly string[],
  valueOptions: ReadonlySet<string>,
): string | undefined {
  const index = firstArgumentIndex(args, valueOptions)
  return index === undefined ? undefined : args[index]
}

function pnpmScript(args: readonly string[]): string | undefined {
  const actionIndex = firstArgumentIndex(args, PNPM_VALUE_OPTIONS)
  if (actionIndex === undefined) {
    return undefined
  }
  const action = args[actionIndex]!
  if (action === 'run') {
    return firstArgument(args.slice(actionIndex + 1), PNPM_VALUE_OPTIONS)
  }
  if (action === 'exec') {
    return firstArgument(args.slice(actionIndex + 1), PNPM_EXEC_VALUE_OPTIONS)
  }
  return action
}

function isHungryPnpm(args: readonly string[]): boolean {
  if (isInspection(args)) {
    return false
  }
  const action = pnpmScript(args)
  if (
    action === 'install' ||
    (action !== undefined && HUNGRY_PNPM_SCRIPTS.has(action))
  ) {
    return true
  }
  return action !== undefined && HUNGRY_BINARIES.includes(action)
}

export function isHungryCommand(command: string): boolean {
  for (let i = 0, { length } = HUNGRY_BINARIES; i < length; i += 1) {
    const binary = HUNGRY_BINARIES[i]!
    if (
      commandsFor(command, binary).some(segment => !isInspection(segment.args))
    ) {
      return true
    }
  }
  if (
    commandsFor(command, 'git').some(
      segment =>
        !isInspection(segment.args) &&
        firstArgument(segment.args, GIT_VALUE_OPTIONS) === 'push',
    )
  ) {
    return true
  }
  if (
    commandsFor(command, 'cargo').some(
      segment =>
        !isInspection(segment.args) &&
        firstArgument(segment.args, NO_VALUE_OPTIONS) === 'build',
    )
  ) {
    return true
  }
  return commandsFor(command, 'pnpm').some(segment =>
    isHungryPnpm(segment.args),
  )
}

export function parseProcessRows(stdout: string): ProcessRow[] {
  const rows: ProcessRow[] = []
  const lines = stdout.split(/\r?\n/u)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const rawLine = lines[i]!
    const line = rawLine.trim()
    // Capture PID, PPID, RSS KiB, then the command path.
    const match = /^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/u.exec(line)
    if (!match) {
      continue
    }
    const fullCommand = match[4] ?? ''
    rows.push({
      command: fullCommand.split('/').pop() || fullCommand,
      pid: Number(match[1]),
      ppid: Number(match[2]),
      rssBytes: Number(match[3]) * 1024,
    })
  }
  return rows
}

export function sessionRootPid(
  rows: readonly ProcessRow[],
  startPid: number,
): number {
  const byPid = new Map(rows.map(row => [row.pid, row]))
  let current = byPid.get(startPid)
  for (let hops = 0; current !== undefined && hops <= rows.length; hops += 1) {
    if (AGENT_ROOT_COMMANDS.has(current.command)) {
      return current.pid
    }
    if (current.ppid <= 1) {
      return startPid
    }
    current = byPid.get(current.ppid)
  }
  return startPid
}

export function subtreeSamples(
  rows: readonly ProcessRow[],
  rootPid: number,
): ProcessSample[] {
  const children = new Map<number, ProcessRow[]>()
  const byPid = new Map<number, ProcessRow>()
  for (const row of rows) {
    byPid.set(row.pid, row)
    const group = children.get(row.ppid) ?? []
    group.push(row)
    children.set(row.ppid, group)
  }
  const samples: ProcessSample[] = []
  const seen = new Set<number>()
  const pending = [rootPid]
  while (pending.length > 0) {
    const pid = pending.pop()!
    if (seen.has(pid)) {
      continue
    }
    seen.add(pid)
    const row = byPid.get(pid)
    if (row) {
      samples.push({
        command: row.command,
        pid: row.pid,
        rssBytes: row.rssBytes,
      })
    }
    for (const child of children.get(pid) ?? []) {
      pending.push(child.pid)
    }
  }
  return samples
}

export function sampleProcessScope(): ProcessScope {
  try {
    const result = spawnSync('ps', ['-Ao', 'pid=,ppid=,rss=,comm='], {
      encoding: 'utf8',
      timeout: spawnTimeoutMs(5000),
    })
    if (result.status !== 0) {
      return { label: 'current process subtree', samples: [] }
    }
    const rows = parseProcessRows(String(result.stdout ?? ''))
    const rootPid = sessionRootPid(rows, process.pid)
    const root = rows.find(row => row.pid === rootPid)
    return {
      label: `${root?.command ?? 'process'}[${rootPid}] subtree`,
      samples: subtreeSamples(rows, rootPid),
    }
  } catch {
    return { label: 'current process subtree', samples: [] }
  }
}

export function sampleProcesses(): ProcessSample[] {
  return [...sampleProcessScope().samples]
}

function rejection(
  reason: string,
  scope: ProcessScope,
  host: HostMemorySnapshot,
): GuardResult {
  return block(
    [
      `memory-pressure-guard: ${reason}.`,
      `saw: process scope=${scope.label}; ${hostMemoryStatus(host)}`,
      'fix: run pnpm run sweep --resources --json.',
    ].join('\n'),
  )
}

/**
 * The host-side rejection, when the host telemetry blocks the command:
 * unknown telemetry or a pressure/headroom block. Undefined when the host
 * state is clean.
 */
function hostBlockRejection(
  host: HostMemorySnapshot,
  scope: ProcessScope,
): GuardResult | undefined {
  const evaluation = evaluateHostMemory(host)
  if (evaluation.state === 'unknown') {
    return rejection('host telemetry is unknown', scope, host)
  }
  if (evaluation.state !== 'blocked') {
    return undefined
  }
  if (evaluation.metric === 'pressure') {
    return rejection('host pressure is ' + host.pressure, scope, host)
  }
  return rejection(
    'host headroom is ' + formatGigabytes(host.usableHeadroomBytes ?? 0),
    scope,
    host,
  )
}

export function checkCommand(
  command: string,
  payload: ToolCallPayload,
  options: MemoryPressureOptions = {},
): GuardResult {
  if (!isHungryCommand(command)) {
    return undefined
  }
  // The operator's fresh phrase lifts the block: the pressure advisory is
  // real, but a human who says 'proceed' owns the slowdown, not the guard.
  if (operatorBypassPresent(payload, bypassPhrasesFor(['memory-pressure']))) {
    return undefined
  }
  const scope = options.scopeSample
    ? options.scopeSample()
    : options.sample
      ? { label: 'injected process subtree', samples: options.sample() }
      : sampleProcessScope()
  const host = options.host ?? (options.hostSample ?? sampleHostMemory)()
  if (scope.samples.length === 0) {
    return rejection('process sampling is unavailable', scope, host)
  }
  const hostRejection = hostBlockRejection(host, scope)
  if (hostRejection !== undefined) {
    return hostRejection
  }
  const resident = residentBytes(scope.samples)
  const ceiling =
    options.residentCeilingBytes ??
    defaultResidentCeilingBytes(host.physicalMemoryBytes ?? os.totalmem())
  if (resident >= ceiling) {
    return rejection(
      `toolchain resident is ${formatGigabytes(resident)} against a ${formatGigabytes(ceiling)} ceiling`,
      scope,
      host,
    )
  }
  return undefined
}

export const check = bashGuard(checkCommand)

export const hook = defineHook({
  bypass: ['memory-pressure'],
  check,
  event: 'PreToolUse',
  matcher: ['Bash'],
  type: 'guard',
})

void runHook(hook, import.meta.url)
