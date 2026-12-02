import { ROUTING_CAPABILITIES } from './catalog.mts'
import type { TaskClass, TaskDescriptor } from './types.mts'

const ACCESS = new Set(['read', 'write'])
const BLAST_RADIUS = new Set(['vowen', 'local', 'repository'])
const BREADTH = new Set(['vowen', 'one-file', 'package', 'repository'])
const CONTEXT = new Set(['large', 'medium', 'small'])
const DURATION = new Set(['long', 'medium', 'short'])
const NETWORK = new Set(['forbidden', 'optional', 'required'])
const REVERSIBILITY = new Set(['guarded', 'irreversible', 'reversible'])
const TASK_CLASSES = new Set<TaskClass>([
  'contested-judgment',
  'implementation',
  'mechanical',
  'synthesis',
])

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function stringMember(
  value: unknown,
  allowed: ReadonlySet<string>,
): string | undefined {
  return typeof value === 'string' && allowed.has(value) ? value : undefined
}

function boundedCategory(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed.length > 0 &&
    trimmed.length <= 64 &&
    /^[a-z][a-z0-9-]*$/u.test(trimmed)
    ? trimmed
    : undefined
}

function routingCapabilities(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const valid = value.every(
    capability =>
      typeof capability === 'string' &&
      capability.length > 0 &&
      capability.length <= 32 &&
      /^[a-z][a-z0-9-]*$/u.test(capability),
  )
  if (!valid || value.length > 16) {
    return undefined
  }
  return [...new Set(value)].toSorted((left, right) => {
    const leftKnown = ROUTING_CAPABILITIES.has(left)
    const rightKnown = ROUTING_CAPABILITIES.has(right)
    return leftKnown === rightKnown
      ? left.localeCompare(right)
      : leftKnown
        ? -1
        : 1
  })
}

function descriptorIsComplete(descriptor: Record<string, unknown>): boolean {
  const requiredValues = [
    descriptor['category'],
    descriptor['access'],
    descriptor['capabilities'],
    descriptor['network'],
    descriptor['breadth'],
    descriptor['duration'],
    descriptor['context'],
    descriptor['taskClass'],
    descriptor['reversibility'],
    descriptor['blastRadius'],
  ]
  const hasBooleans =
    typeof descriptor['repositoryRules'] === 'boolean' &&
    typeof descriptor['independentAuthorship'] === 'boolean'
  return !requiredValues.includes(undefined) && hasBooleans
}

export function parseTaskDescriptor(value: unknown): TaskDescriptor {
  const input = recordValue(value)
  const descriptor = {
    category: boundedCategory(input?.['category']),
    access: stringMember(input?.['access'], ACCESS),
    capabilities: routingCapabilities(input?.['capabilities']),
    network: stringMember(input?.['network'], NETWORK),
    breadth: stringMember(input?.['breadth'], BREADTH),
    duration: stringMember(input?.['duration'], DURATION),
    context: stringMember(input?.['context'], CONTEXT),
    taskClass: stringMember(input?.['taskClass'], TASK_CLASSES),
    reversibility: stringMember(input?.['reversibility'], REVERSIBILITY),
    blastRadius: stringMember(input?.['blastRadius'], BLAST_RADIUS),
    repositoryRules: input?.['repositoryRules'],
    independentAuthorship: input?.['independentAuthorship'],
  }
  if (!descriptorIsComplete(descriptor)) {
    throw new Error(
      'Invalid task descriptor. Where: routing input. Saw: a missing or unsupported field. Wanted: the bounded routing schema. Fix: supply every documented descriptor field.',
    )
  }
  return descriptor as TaskDescriptor
}
