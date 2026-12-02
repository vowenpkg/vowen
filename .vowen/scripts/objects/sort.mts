/**
 * Stable object key ordering used when generating manifest output.
 */
export function toSortedObject<T extends object>(object: T): T {
  const entries = Reflect.ownKeys(object).map(
    key => [key, object[key as keyof T]] as const,
  )
  const symbols = entries.filter(([key]) => typeof key === 'symbol')
  const strings = entries.filter(([key]) => typeof key !== 'symbol')
  const compare = (
    a: readonly [PropertyKey, unknown],
    b: readonly [PropertyKey, unknown],
  ): number => String(a[0]).localeCompare(String(b[0]))
  return Object.fromEntries([
    ...symbols.toSorted(compare),
    ...strings.toSorted(compare),
  ]) as T
}
