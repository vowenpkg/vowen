import { readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'

import { createLoopbackJudgmentClient } from '../../typed-judgment/client.mts'
import { routingCandidates } from './catalog.mts'
import { parseTaskDescriptor } from './descriptor.mts'
import { eligibleRoutingCandidates } from './eligibility.mts'
import { probeRoutingAvailability } from './runtime.mts'
import { routeAvailableTask } from './service.mts'
import type {
  RoutingAvailability,
  RoutingDecision,
  RoutingJudgmentEvaluator,
  RoutingPolicy,
  RoutingRolloutMode,
  TaskDescriptor,
} from './types.mts'

export const ROUTING_DESCRIPTOR_LIMIT_BYTES = 64 * 1024

export interface RoutingCliContext {
  readonly repoRoot: string
  readonly mode: RoutingRolloutMode
}

export interface RoutingCliDependencies {
  readonly evaluator?: RoutingJudgmentEvaluator | undefined
  readonly probeAvailability?: (() => Promise<RoutingAvailability>) | undefined
  readonly readDescriptor?: ((file: string) => unknown) | undefined
}

export interface RoutingModelStatus {
  readonly authenticated: boolean
  readonly available: boolean
  readonly candidate: string
  readonly eligible: boolean
  readonly installed: boolean
  readonly rejected: readonly string[]
}

export const ROUTING_DECISION_POLICY = Object.freeze({
  confidenceThreshold: 0.7,
  marginThreshold: 0.2,
})

export function routingPolicy(mode: RoutingRolloutMode): RoutingPolicy {
  return {
    mode,
    confidenceThreshold: ROUTING_DECISION_POLICY.confidenceThreshold,
    marginThreshold: ROUTING_DECISION_POLICY.marginThreshold,
    allowedProviders: ['fireworks-ai', 'openai', 'synthetic'],
    allowNetwork: false,
    allowWrite: true,
    requireIsolation: false,
    requireIndependentReview: false,
    requireSoaked: false,
    requireConcurrencyCapacity: false,
  }
}

function descriptorPath(repoRoot: string, file: string): string {
  const resolved = path.resolve(repoRoot, file)
  const relative = path.relative(repoRoot, resolved)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(
      'Task descriptor rejected. Where: ai-balancer route. Saw: a path outside this repository. Wanted: a repository-contained JSON file. Fix: move the descriptor into this checkout.',
    )
  }
  return resolved
}

function containedRealDescriptorPath(repoRoot: string, file: string): string {
  const resolved = descriptorPath(repoRoot, file)
  let realRoot: string
  let realFile: string
  try {
    realRoot = realpathSync(repoRoot)
    realFile = realpathSync(resolved)
  } catch {
    throw new Error(
      'Task descriptor rejected. Where: ai-balancer route. Saw: an unreadable file. Wanted: one readable repository-contained JSON file. Fix: check the path and file permissions.',
    )
  }
  const relative = path.relative(realRoot, realFile)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(
      'Task descriptor rejected. Where: ai-balancer route. Saw: a path outside this repository. Wanted: a repository-contained JSON file. Fix: move the descriptor into this checkout.',
    )
  }
  return realFile
}

export function readRoutingDescriptor(
  repoRoot: string,
  file: string,
): TaskDescriptor {
  const resolved = containedRealDescriptorPath(repoRoot, file)
  const size = statSync(resolved).size
  if (size > ROUTING_DESCRIPTOR_LIMIT_BYTES) {
    throw new Error(
      'Task descriptor rejected. Where: ai-balancer route. Saw: ' +
        String(size) +
        ' bytes. Wanted: at most ' +
        String(ROUTING_DESCRIPTOR_LIMIT_BYTES) +
        ' bytes. Fix: keep only bounded routing facts.',
    )
  }
  let value: unknown
  try {
    value = JSON.parse(readFileSync(resolved, 'utf8'))
  } catch {
    throw new Error(
      'Task descriptor rejected. Where: ai-balancer route. Saw: malformed JSON. Wanted: one valid descriptor object. Fix: correct the JSON file.',
    )
  }
  return parseTaskDescriptor(value)
}

function modelStatusTask(): TaskDescriptor {
  return {
    category: 'status',
    access: 'read',
    capabilities: ['read'],
    network: 'forbidden',
    breadth: 'one-file',
    duration: 'short',
    context: 'small',
    taskClass: 'mechanical',
    reversibility: 'reversible',
    blastRadius: 'local',
    repositoryRules: false,
    independentAuthorship: false,
  }
}

export function routingModelStatuses(
  availability: RoutingAvailability,
  policy: RoutingPolicy,
): RoutingModelStatus[] {
  const candidates = routingCandidates()
  const result = eligibleRoutingCandidates(
    candidates,
    availability,
    modelStatusTask(),
    policy,
  )
  const eligible = new Set(result.eligible.map(candidate => candidate.id))
  const drops = new Map(
    result.dropped.map(drop => [drop.candidateId, drop.reasons]),
  )
  return candidates.map(candidate => {
    const harness = availability.harnesses.get(candidate.harness.id)
    const model = availability.models.get(candidate.model.id)
    return {
      __proto__: null,
      authenticated: harness?.authenticated === true,
      available: model?.available === true,
      candidate: candidate.id,
      eligible: eligible.has(candidate.id),
      installed: harness?.installed === true,
      rejected: drops.get(candidate.id) ?? [],
    }
  })
}

export async function runRoutingCommand(
  action: 'models' | 'route',
  args: readonly string[],
  context: RoutingCliContext,
  dependencies: RoutingCliDependencies = {},
): Promise<RoutingDecision | RoutingModelStatus[]> {
  if (action === 'models') {
    if (args.length !== 0) {
      throw new Error(
        'Models command rejected. Where: ai-balancer models. Saw: extra arguments. Wanted: no arguments. Fix: run pnpm run ai-balancer models.',
      )
    }
    const availability = await (
      dependencies.probeAvailability ?? probeRoutingAvailability
    )()
    const policy = routingPolicy(context.mode)
    return routingModelStatuses(availability, policy)
  }
  if (args.length !== 1) {
    throw new Error(
      'Route command rejected. Where: ai-balancer route. Saw: a missing or extra descriptor path. Wanted: one JSON file. Fix: run pnpm run ai-balancer route <task-descriptor-file>.',
    )
  }
  const availability = await (
    dependencies.probeAvailability ?? probeRoutingAvailability
  )()
  const policy = routingPolicy(context.mode)
  const task = dependencies.readDescriptor
    ? parseTaskDescriptor(dependencies.readDescriptor(args[0]!))
    : readRoutingDescriptor(context.repoRoot, args[0]!)
  return await routeAvailableTask({
    availability,
    evaluator:
      context.mode === 'off'
        ? undefined
        : (dependencies.evaluator ?? createLoopbackJudgmentClient()),
    policy,
    task,
  })
}
