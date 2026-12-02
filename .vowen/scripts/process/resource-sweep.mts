import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'

import {
  classifyResourceInventory,
  largestConsumers,
  protectionReason,
  sameImmutableProcess,
} from './resource-policy.mts'
import {
  readResourceInventory,
  resourceRoleForProcess,
} from './resource-inspection.mts'
import { REPO_ROOT } from '../paths.mts'
import { MAX_RESOURCE_SWEEP_BUDGET_MS } from './resource-types.mts'

import type {
  ResourceInventory,
  ResourceProcess,
  ResourceProcessReport,
  ResourceSweepDependencies,
  ResourceSweepOptions,
  ResourceSweepParseResult,
  ResourceSweepReport,
} from './resource-types.mts'

export { parseResourceProcessTable } from './resource-inspection.mts'
export {
  MAX_RESOURCE_CONSUMER_REPORT_COUNT,
  MAX_RESOURCE_PROBE_COUNT,
  MAX_RESOURCE_PROCESS_COUNT,
  MAX_RESOURCE_SWEEP_BUDGET_MS,
  MIN_RESOURCE_ORPHAN_AGE_MS,
} from './resource-types.mts'
export type {
  ResourceClaims,
  ResourceDescriptorProbe,
  ResourceInventory,
  ResourceProcess,
  ResourceProcessReport,
  ResourceProtectedReport,
  ResourceRole,
  ResourceSweepDependencies,
  ResourceSweepOptions,
  ResourceSweepParseResult,
  ResourceSweepReport,
} from './resource-types.mts'

function copyReport(report: ResourceSweepReport): ResourceSweepReport {
  return {
    ...report,
    candidate: [...report.candidate],
    duplicate: [...report.duplicate],
    errors: [...report.errors],
    exited: [...report.exited],
    highDescriptorConsumers: [...report.highDescriptorConsumers],
    largestConsumers: [...report.largestConsumers],
    protected: [...report.protected],
    selected: [...report.selected],
    signalled: [...report.signalled],
    survivors: [...report.survivors],
    system: [...report.system],
    unknown: [...report.unknown],
    zombie: [...report.zombie],
  }
}

function currentMatching(
  selected: readonly ResourceProcess[],
  current: ResourceInventory,
): ResourceProcess[] {
  const byPid = new Map(
    current.processes.map(entry => [entry.pid, entry] as const),
  )
  return selected.filter(entry => {
    const observed = byPid.get(entry.pid)
    return observed !== undefined && sameImmutableProcess(entry, observed)
  })
}

function mergeResourceReports(
  previous: ResourceSweepReport,
  current: ResourceSweepReport,
): ResourceSweepReport {
  const uniqueProcesses = (
    left: readonly ResourceProcessReport[],
    right: readonly ResourceProcessReport[],
  ): ResourceProcessReport[] => [
    ...new Map([...left, ...right].map(entry => [entry.pid, entry])).values(),
  ]
  return {
    ...current,
    errors: [...new Set([...previous.errors, ...current.errors])],
    exited: uniqueProcesses(previous.exited, current.exited),
    highDescriptorConsumers: uniqueProcesses(
      previous.highDescriptorConsumers,
      current.highDescriptorConsumers,
    ),
    selected: uniqueProcesses(previous.selected, current.selected),
    signalled: [
      ...new Map(
        [...previous.signalled, ...current.signalled].map(entry => [
          `${entry.pid}:${entry.signal}`,
          entry,
        ]),
      ).values(),
    ],
  }
}

// Explicit pre-signal revalidation.
// oxlint-disable-next-line complexity -- signals
async function runResourceSweepOnce(
  config: ResourceSweepOptions,
  dependencies: ResourceSweepDependencies,
  deadline: number,
): Promise<ResourceSweepReport> {
  const opts = { __proto__: null, ...config } as typeof config
  const now = dependencies.now ?? Date.now
  const readInventory = dependencies.readInventory ?? readResourceInventory
  const sendSignal =
    dependencies.signal ?? ((pid, signal) => process.kill(pid, signal))
  const wait = dependencies.sleep ?? sleep
  const repoRoot = opts.repoRoot ?? REPO_ROOT
  const first = readInventory(repoRoot, { deadline })
  const report = classifyResourceInventory(first)
  if (now() >= deadline) {
    report.timedOut = true
  }
  if (!opts.fix) {
    return report
  }
  if (
    !first.complete ||
    first.errors.some(error => error.startsWith('process table unavailable'))
  ) {
    return report
  }
  const byPid = new Map(
    first.processes.map(entry => [entry.pid, entry] as const),
  )
  const selected = report.candidate
    .map(candidate => byPid.get(candidate.pid)!)
    .filter(Boolean)
  const termSignalled = new Set<number>()
  report.selected.push(...report.candidate)
  for (let i = 0, { length } = selected; i < length; i += 1) {
    const entry = selected[i]!
    if (now() >= deadline) {
      report.timedOut = true
      return report
    }
    const current = readInventory(repoRoot, { deadline })
    const observed = current.processes.find(
      processEntry => processEntry.pid === entry.pid,
    )
    if (now() >= deadline) {
      report.timedOut = true
    }
    if (
      report.timedOut ||
      !observed ||
      observed.state.startsWith('Z') ||
      observed.uid !== current.uid ||
      resourceRoleForProcess(observed) !== resourceRoleForProcess(entry) ||
      !sameImmutableProcess(entry, observed) ||
      protectionReason(observed, current)
    ) {
      continue
    }
    try {
      sendSignal(entry.pid, 'SIGTERM')
      termSignalled.add(entry.pid)
      report.signalled.push({ pid: entry.pid, signal: 'SIGTERM' })
    } catch (error) {
      report.errors.push(
        `TERM failed for pid ${entry.pid}: ${error instanceof Error ? error.name : 'unknown error'}`,
      )
    }
  }
  if (termSignalled.size > 0 && now() < deadline) {
    await wait(Math.min(1000, Math.max(0, deadline - now())))
  }
  const afterTerm = readInventory(repoRoot, { deadline })
  const survivors = currentMatching(
    selected.filter(entry => termSignalled.has(entry.pid)),
    afterTerm,
  )
  const survivorReport = classifyResourceInventory(afterTerm)
  const protectedByPid = new Map(
    survivorReport.protected.map(entry => [entry.pid, entry] as const),
  )
  for (let i = 0, { length } = survivors; i < length; i += 1) {
    const entry = survivors[i]!
    if (now() >= deadline) {
      report.timedOut = true
      break
    }
    const current = readInventory(repoRoot, { deadline })
    const observed = current.processes.find(
      processEntry => processEntry.pid === entry.pid,
    )
    if (now() >= deadline) {
      report.timedOut = true
    }
    if (
      report.timedOut ||
      !observed ||
      observed.state.startsWith('Z') ||
      observed.uid !== current.uid ||
      resourceRoleForProcess(observed) !== resourceRoleForProcess(entry) ||
      !sameImmutableProcess(entry, observed) ||
      protectionReason(observed, current)
    ) {
      continue
    }
    if (resourceRoleForProcess(entry) === 'fff-mcp') {
      continue
    }
    try {
      sendSignal(entry.pid, 'SIGKILL')
      report.signalled.push({ pid: entry.pid, signal: 'SIGKILL' })
    } catch (error) {
      report.errors.push(
        `KILL failed for pid ${entry.pid}: ${error instanceof Error ? error.name : 'unknown error'}`,
      )
    }
  }
  const final = readInventory(repoRoot, { deadline })
  const finalMatches = currentMatching(selected, final)
  const finalPids = new Set(finalMatches.map(entry => entry.pid))
  const candidates = report.candidate
  for (let i = 0, { length } = candidates; i < length; i += 1) {
    const candidate = candidates[i]!
    if (!final.complete) {
      report.survivors.push(candidate)
      continue
    }
    if (finalPids.has(candidate.pid)) {
      report.survivors.push(candidate)
    } else {
      report.exited.push(candidate)
    }
  }
  for (let i = 0, { length } = survivors; i < length; i += 1) {
    const entry = survivors[i]!
    const protectedEntry = protectedByPid.get(entry.pid)
    if (
      protectedEntry &&
      !report.protected.some(item => item.pid === entry.pid)
    ) {
      report.protected.push(protectedEntry)
    }
  }
  report.host = final.host
  report.largestConsumers = largestConsumers(final.processes)
  report.sampledRssKb = final.processes.reduce(
    (sum, entry) => sum + entry.rssKb,
    0,
  )
  return copyReport(report)
}

// Closed option parser.
// oxlint-disable-next-line complexity -- parser
export function parseResourceSweepArgs(
  args: readonly string[],
): ResourceSweepParseResult {
  const { values, tokens } = parseArgs({
    args: args.filter(arg => arg !== '--json'),
    options: {
      'budget-ms': { type: 'string' },
      candidate: { type: 'string' },
      'dry-run': { default: false, type: 'boolean' },
      resources: { default: false, type: 'boolean' },
      'stale-days': { type: 'string' },
      target: { type: 'string' },
    },
    strict: true,
    tokens: true,
  })
  const seen = new Set<string>()
  for (const token of tokens) {
    if (token.kind !== 'option') {
      continue
    }
    if (seen.has(token.name)) {
      throw new TypeError(`Duplicate resource sweep option: --${token.name}`)
    }
    seen.add(token.name)
  }
  if (values.resources !== true) {
    throw new TypeError('Resource sweep requires --resources.')
  }
  if (
    values.candidate !== undefined ||
    values['stale-days'] !== undefined ||
    values.target !== undefined
  ) {
    throw new TypeError(
      'Resource sweep cannot mix resource and worktree options.',
    )
  }
  const budgetMs =
    values['budget-ms'] === undefined ? undefined : Number(values['budget-ms'])
  if (
    budgetMs !== undefined &&
    (!Number.isInteger(budgetMs) ||
      budgetMs <= 0 ||
      budgetMs > MAX_RESOURCE_SWEEP_BUDGET_MS)
  ) {
    throw new TypeError(
      'Invalid resource sweep budget. Supply milliseconds from 1 through 60000.',
    )
  }
  return { budgetMs: budgetMs ?? 15_000, fix: values['dry-run'] !== true }
}

export async function runResourceSweep(
  config: ResourceSweepOptions,
  dependencies: ResourceSweepDependencies = {},
): Promise<ResourceSweepReport> {
  const opts = { __proto__: null, ...config } as typeof config
  const now = dependencies.now ?? Date.now
  const wait = dependencies.sleep ?? sleep
  const budgetMs = opts.budgetMs ?? 15_000
  const deadline = now() + budgetMs
  const repoRoot = opts.repoRoot ?? REPO_ROOT
  let report = await runResourceSweepOnce(
    { ...opts, budgetMs },
    dependencies,
    deadline,
  )
  if (!opts.fix) {
    return report
  }
  let polls = 0
  let delayMs = 250
  while (report.protected.length > 0 && now() < deadline) {
    const delay = Math.min(delayMs, deadline - now())
    if (delay <= 0) {
      break
    }
    await wait(delay)
    if (now() >= deadline) {
      break
    }
    polls += 1
    const inventory = (dependencies.readInventory ?? readResourceInventory)(
      repoRoot,
      { deadline },
    )
    const classification = classifyResourceInventory(inventory)
    const next =
      classification.candidate.length > 0
        ? await runResourceSweepOnce(
            { ...opts, budgetMs: Math.max(1, deadline - now()) },
            dependencies,
            deadline,
          )
        : classification
    report = mergeResourceReports(report, next)
    delayMs = Math.min(delayMs * 2, 4000)
  }
  return {
    ...report,
    polls,
    protectedWaitExpired: report.protected.length > 0 && now() >= deadline,
  }
}
