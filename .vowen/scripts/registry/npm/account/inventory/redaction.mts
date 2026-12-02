import { scanSecretValues } from '../../../../../../packages/ai/catalog/hooks/vowen/_shared/token-patterns.mts'

export const REDACTED = '[redacted]'
export const OMITTED = '[omitted]'

// Match whole credential names or embedded credential and payment markers.
const SECRET_KEY =
  /^(?:apikey|otp|password|recoverycodes?|secret|sessionid|token)$|bearer|cookie|csrf|linkstate|privatekey|payment|creditcard|downloadurl/i
const OMITTED_KEYS = new Set(['avatars', 'chunks'])

export const INVENTORY_BOUNDS = Object.freeze({
  array: 256,
  bytes: 128 * 1024,
  depth: 12,
  keys: 128,
  nodes: 4096,
  string: 4096,
})

export interface BoundedInventoryValue {
  value: unknown
  truncated: boolean
}

interface RedactionBudget {
  nodes: number
  bytes: number
  truncated: boolean
  ancestors: WeakSet<object>
}

export function inventoryOwnValue(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    return descriptor && 'value' in descriptor ? descriptor.value : undefined
  } catch {
    return undefined
  }
}

function redactInventoryString(value: string, budget: RedactionBudget): string {
  if (value.length > INVENTORY_BOUNDS.string) {
    budget.truncated = true
    return OMITTED
  }
  budget.bytes += value.length * 6
  if (budget.bytes > INVENTORY_BOUNDS.bytes - 128) {
    budget.truncated = true
    return OMITTED
  }
  return scanSecretValues(value) ? REDACTED : value
}

function inventoryDescriptorAllowed(
  key: string,
  descriptor: PropertyDescriptor,
): boolean {
  return (
    'value' in descriptor &&
    key !== 'toJSON' &&
    key.length <= 128 &&
    !scanSecretValues(key) &&
    /^[\w .:@/-]+$/.test(key)
  )
}

function inventoryBudgetExhausted(
  count: number,
  limit: number,
  budget: RedactionBudget,
): boolean {
  return (
    count >= limit ||
    budget.nodes >= INVENTORY_BOUNDS.nodes ||
    budget.bytes > INVENTORY_BOUNDS.bytes - 128
  )
}

function redactInventoryProperty(
  key: string,
  value: unknown,
  depth: number,
  budget: RedactionBudget,
): unknown {
  if (SECRET_KEY.test(key)) {
    return REDACTED
  }
  if (OMITTED_KEYS.has(key)) {
    return OMITTED
  }
  return redactInventoryValue(value, depth + 1, budget)
}

function redactInventoryProperties(
  value: object,
  depth: number,
  budget: RedactionBudget,
): unknown {
  const array = Array.isArray(value)
  const output: unknown[] | Record<string, unknown> = array
    ? []
    : Object.create(null)
  const limit = array ? INVENTORY_BOUNDS.array : INVENTORY_BOUNDS.keys
  let count = 0
  // Own descriptors omit accessors, including toJSON, without invoking them.
  for (const key in value) {
    if (inventoryBudgetExhausted(count, limit, budget)) {
      budget.truncated = true
      break
    }
    count += 1
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor) {
      continue
    }
    if (!inventoryDescriptorAllowed(key, descriptor)) {
      budget.truncated = true
      continue
    }
    if (array && String(Number(key)) !== key) {
      continue
    }
    budget.bytes += key.length * 6 + 4
    const selected = redactInventoryProperty(
      key,
      descriptor.value,
      depth,
      budget,
    )
    if (array) {
      ;(output as unknown[]).push(selected)
    } else {
      ;(output as Record<string, unknown>)[key] = selected
    }
  }
  return output
}

function redactInventoryObject(
  value: object,
  depth: number,
  budget: RedactionBudget,
): unknown {
  if (depth >= INVENTORY_BOUNDS.depth || budget.ancestors.has(value)) {
    budget.truncated = true
    return OMITTED
  }
  budget.ancestors.add(value)
  try {
    return redactInventoryProperties(value, depth, budget)
  } catch {
    budget.truncated = true
    return OMITTED
  } finally {
    budget.ancestors.delete(value)
  }
}

function redactInventoryValue(
  value: unknown,
  depth: number,
  budget: RedactionBudget,
): unknown {
  budget.nodes += 1
  if (
    budget.nodes > INVENTORY_BOUNDS.nodes ||
    budget.bytes > INVENTORY_BOUNDS.bytes - 128
  ) {
    budget.truncated = true
    return OMITTED
  }
  budget.bytes += 16
  if (typeof value === 'string') {
    return redactInventoryString(value, budget)
  }
  if (value === null || typeof value === 'boolean') {
    return value
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined
  }
  if (!value || typeof value !== 'object') {
    return undefined
  }
  return redactInventoryObject(value, depth, budget)
}

export function redactInventoryBounded(value: unknown): BoundedInventoryValue {
  const budget: RedactionBudget = {
    nodes: 0,
    bytes: 0,
    truncated: false,
    ancestors: new WeakSet(),
  }
  const redacted = redactInventoryValue(value, 0, budget)
  if (
    new TextEncoder().encode(JSON.stringify(redacted) ?? '').byteLength >
    INVENTORY_BOUNDS.bytes
  ) {
    return { value: OMITTED, truncated: true }
  }
  return { value: redacted, truncated: budget.truncated }
}

export function redactContext(value: unknown): unknown {
  return redactInventoryBounded(value).value
}
