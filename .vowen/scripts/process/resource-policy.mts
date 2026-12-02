import path from 'node:path'

import {
  collectAncestorPids,
  collectWithDescendants,
} from '../mcp/reset-process.mts'
import { resourceRoleForProcess } from './resource-inspection.mts'
import {
  HIGH_RESOURCE_DESCRIPTOR_COUNT,
  MAX_RESOURCE_CONSUMER_REPORT_COUNT,
  MAX_RESOURCE_PROCESS_COUNT,
  MIN_RESOURCE_ORPHAN_AGE_MS,
} from './resource-types.mts'

import type {
  ResourceInventory,
  ResourceProcess,
  ResourceProcessReport,
  ResourceRole,
  ResourceSweepReport,
} from './resource-types.mts'

export function descriptorProtectionReason(
  entry: ResourceProcess,
  inventory: ResourceInventory,
): string | undefined {
  const descriptor = inventory.descriptors.get(entry.pid)
  return !descriptor?.ok ||
    descriptor.input !== 'disconnected' ||
    !descriptor.outputDisconnected ||
    !descriptor.alternateTransportDisconnected
    ? 'stdio transport is not proven disconnected'
    : undefined
}

export function emptyReport(inventory: ResourceInventory): ResourceSweepReport {
  return {
    candidate: [],
    duplicate: [],
    errors: [...inventory.errors],
    exited: [],
    highDescriptorConsumers: [],
    host: inventory.host,
    largestConsumers: largestConsumers(inventory.processes),
    protected: [],
    sampledRssKb: inventory.processes.reduce(
      (sum, entry) => sum + entry.rssKb,
      0,
    ),
    selected: [],
    signalled: [],
    survivors: [],
    system: [],
    timedOut: false,
    unknown: [],
    zombie: [],
  }
}

export function executableName(command: string): string {
  const executable = path.basename(command.trim().split(/\s+/, 1)[0] ?? '')
  return /^[A-Za-z0-9._+-]{1,64}$/.test(executable) ? executable : 'unknown'
}

export function inventoryProtectionReason(
  entry: ResourceProcess,
  inventory: ResourceInventory,
): string | undefined {
  if (!inventory.activeRunsOk) {
    return 'active runs unavailable'
  }
  if (!inventory.claims.ok) {
    return 'claims unavailable'
  }
  if (!inventory.complete) {
    return 'process inventory incomplete'
  }
  if (!entry.cwd) {
    return 'cwd unavailable'
  }
  if (protectedByActiveRun(entry, inventory)) {
    return 'active run owns process tree'
  }
  return processIsClaimed(entry, inventory)
    ? 'active claim overlaps cwd'
    : undefined
}

export function orphanProtectionReason(
  entry: ResourceProcess,
): string | undefined {
  if (entry.ppid !== 1) {
    return 'not reparented to init'
  }
  if (entry.tty !== '-' && entry.tty !== '?' && entry.tty !== '??') {
    return 'has controlling terminal'
  }
  return entry.ageMs < MIN_RESOURCE_ORPHAN_AGE_MS
    ? 'below conservative orphan age'
    : undefined
}

export function pathContains(left: string, right: string): boolean {
  const parent = path.resolve(left)
  const child = path.resolve(right)
  return parent === child || child.startsWith(`${parent}${path.sep}`)
}

export function processIsClaimed(
  entry: ResourceProcess,
  inventory: ResourceInventory,
): boolean {
  if (!entry.cwd) {
    return false
  }
  return inventory.claims.paths.some(
    claim => pathContains(claim, entry.cwd!) || pathContains(entry.cwd!, claim),
  )
}

export function protectedByActiveRun(
  entry: ResourceProcess,
  inventory: ResourceInventory,
): boolean {
  if (!inventory.activeRuns.size) {
    return false
  }
  const relations = inventory.processes.map(processEntry => ({
    __proto__: null,
    pid: processEntry.pid,
    ppid: processEntry.ppid,
  }))
  const activeTree = collectWithDescendants(relations, inventory.activeRuns)
  if (activeTree.has(entry.pid)) {
    return true
  }
  return [...inventory.activeRuns].some(pid =>
    collectAncestorPids(relations, pid).has(entry.pid),
  )
}

export function reportProcess(
  entry: ResourceProcess,
  role: ResourceRole,
  openFileCount?: number | undefined,
): ResourceProcessReport {
  return {
    executable: executableName(entry.command),
    ...(openFileCount === undefined ? {} : { openFileCount }),
    pid: entry.pid,
    role,
    rssKb: entry.rssKb,
    startId: entry.startId,
  }
}

export function classifyResourceInventory(
  inventory: ResourceInventory,
): ResourceSweepReport {
  const report = emptyReport(inventory)
  const roles = new Map<ResourceRole, number>()
  const entries = inventory.processes.slice(0, MAX_RESOURCE_PROCESS_COUNT)
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    const role = resourceRoleForProcess(entry)
    const summary = reportProcess(entry, role)
    if (entry.state.startsWith('Z')) {
      report.zombie.push(summary)
      continue
    }
    if (entry.uid !== inventory.uid) {
      report.system.push(summary)
      continue
    }
    if (role === 'unknown') {
      report.unknown.push(summary)
      continue
    }
    const openFileCount = inventory.descriptors.get(entry.pid)?.openFileCount
    if (
      openFileCount !== undefined &&
      openFileCount >= HIGH_RESOURCE_DESCRIPTOR_COUNT
    ) {
      report.highDescriptorConsumers.push(
        reportProcess(entry, role, openFileCount),
      )
    }
    roles.set(role, (roles.get(role) ?? 0) + 1)
    const reason = protectionReason(entry, inventory)
    if (reason) {
      report.protected.push({ ...summary, reason })
    } else {
      report.candidate.push(summary)
    }
  }
  report.duplicate.push(
    ...[...roles]
      .filter(([, count]) => count > 1)
      .map(([role, count]) => ({ __proto__: null, count, role })),
  )
  return report
}

export function largestConsumers(
  processes: readonly ResourceProcess[],
): ResourceProcessReport[] {
  return processes
    .toSorted((left, right) => right.rssKb - left.rssKb || left.pid - right.pid)
    .slice(0, MAX_RESOURCE_CONSUMER_REPORT_COUNT)
    .map(entry => reportProcess(entry, resourceRoleForProcess(entry)))
}

export function protectionReason(
  entry: ResourceProcess,
  inventory: ResourceInventory,
): string | undefined {
  return (
    inventoryProtectionReason(entry, inventory) ??
    orphanProtectionReason(entry) ??
    descriptorProtectionReason(entry, inventory)
  )
}

export function sameImmutableProcess(
  left: ResourceProcess,
  right: ResourceProcess,
): boolean {
  return (
    left.pid === right.pid &&
    left.uid === right.uid &&
    left.startId === right.startId &&
    left.command === right.command
  )
}
