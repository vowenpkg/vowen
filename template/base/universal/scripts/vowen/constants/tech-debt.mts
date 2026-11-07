/**
 * Maximum current findings before a bounded tech-debt family blocks.
 */
export const TECH_DEBT_VIOLATION_LIMIT = 25

export const SOFT_FILE_LINE_LIMIT = 500
export const HARD_FILE_LINE_LIMIT = 1000

export const FILE_SIZE_RULE_DISABLED_PREFIXES = [
  'template/base/universal/.claude/',
  'template/base/universal/.config/vowen/',
  'template/base/universal/.git-hooks/',
  'template/base/universal/scripts/vowen/',
  'template/base/universal/test/vowen/',
]

export type TechDebtDisposition = 'clear' | 'warning' | 'block'

export function techDebtDisposition(
  findings: number,
  options: { limit?: number } = {},
): TechDebtDisposition {
  const { limit = TECH_DEBT_VIOLATION_LIMIT } = options
  if (!Number.isInteger(findings) || findings < 0) {
    throw new RangeError('Tech-debt findings must be a non-negative integer.')
  }
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError('Tech-debt limit must be a positive integer.')
  }
  if (findings === 0) {
    return 'clear'
  }
  return findings < limit ? 'warning' : 'block'
}
