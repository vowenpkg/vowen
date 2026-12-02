export interface JoinListOptions {
  with?: string
}

const conjunction = new Intl.ListFormat('en', {
  style: 'long',
  type: 'conjunction',
})
const disjunction = new Intl.ListFormat('en', {
  style: 'long',
  type: 'disjunction',
})

export function joinList(
  items: readonly unknown[],
  options?: JoinListOptions,
): string {
  const values = items.map(String)
  switch (options?.with) {
    case 'and':
      return conjunction.format(values)
    case 'or':
      return disjunction.format(values)
    case undefined:
      return values.join('')
    default:
      return values.join(options.with)
  }
}

export function joinAnd(items: readonly unknown[]): string {
  return joinList(items, { with: 'and' })
}

export function joinOr(items: readonly unknown[]): string {
  return joinList(items, { with: 'or' })
}
