import { JudgmentError } from './errors.mts'
import type { JudgmentProvenance } from './types.mts'
import { scanSecretValues } from '../../../../packages/ai/catalog/hooks/vowen/_shared/token-patterns.mts'

const PROVENANCE = new Set(['compaction', 'explicit', 'hook', 'routing'])

export function explicitJudgmentEgressAccepted(
  args: readonly string[],
): boolean {
  const count = args.filter(arg => arg === '--send').length
  if (count > 1) {
    throw new TypeError(
      'Judgment consent failed. Where: command input. Saw: repeated --send. Wanted: at most one explicit send flag. Fix: remove the duplicate --send.',
    )
  }
  return count === 1
}

export function assertJudgmentProvenance(
  value: string,
): asserts value is JudgmentProvenance {
  if (!PROVENANCE.has(value)) {
    throw new JudgmentError('invalid_request')
  }
}

function collectJudgmentStrings(value: unknown, output: string[]): string {
  if (typeof value === 'string') {
    output.push(value)
    return value
  }
  const nested: string[] = []
  if (Array.isArray(value)) {
    for (const entry of value) {
      nested.push(collectJudgmentStrings(entry, output))
    }
  } else if (value !== null && typeof value === 'object') {
    const entries = Object.values(value)
    for (let index = 0, { length } = entries; index < length; index += 1) {
      nested.push(collectJudgmentStrings(entries[index], output))
    }
  }
  const combined = nested.join('')
  if (combined.length > 0) {
    output.push(combined)
  }
  return combined
}

export function assertJudgmentEgress(body: string): void {
  const values: string[] = []
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    throw new JudgmentError('invalid_request')
  }
  collectJudgmentStrings(parsed, values)
  if (
    scanSecretValues(body) !== undefined ||
    scanSecretValues(values.join('\n')) !== undefined
  ) {
    throw new JudgmentError('invalid_request')
  }
}

export function normalizeJudgmentToolName(value: string): string {
  const lower = value.toLowerCase()
  if (/(?:cat|read|view)/u.test(lower)) {
    return 'read'
  }
  if (/(?:edit|patch|write)/u.test(lower)) {
    return 'write'
  }
  if (/(?:find|grep|rg|search)/u.test(lower)) {
    return 'search'
  }
  if (/(?:bash|command|exec|shell)/u.test(lower)) {
    return 'command'
  }
  if (/(?:browser|chrome|playwright)/u.test(lower)) {
    return 'browser'
  }
  return 'other'
}
