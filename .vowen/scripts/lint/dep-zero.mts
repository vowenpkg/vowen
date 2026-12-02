import { parseSync } from 'rolldown/utils'

export function declaresDepZero(source: string): boolean {
  const parsed = parseSync('dep-zero.mts', source)
  if (parsed.errors.length) {
    return false
  }
  const firstStatement = parsed.program.body[0]?.start ?? source.length
  const header = parsed.comments
    .filter(comment => comment.end <= firstStatement)
    .map(comment => comment.value)
    .join('\n')
  // Explicit dep-0, dependency-free, dep-free, and zero-dependency declarations.
  const declared =
    /\b(?:dep(?:endency)?[- ]free|dep-0|zero[- ]dep(?:endencies|endency)?)\b/i
  return (
    declared.test(header) ||
    /\bbefore\b[\s\S]{0,100}\b(?:node_modules|pnpm install)\b/i.test(header) ||
    /\bnode_modules\s+is\s+unavailable\b/i.test(header)
  )
}
