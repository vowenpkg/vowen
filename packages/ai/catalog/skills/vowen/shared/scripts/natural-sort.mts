let naturalComparator: ((left: string, right: string) => number) | undefined

export function naturalCompare(left: string, right: string): number {
  if (naturalComparator === undefined) {
    naturalComparator = new Intl.Collator(undefined, {
      numeric: true,
      sensitivity: 'base',
    }).compare
  }
  return naturalComparator(left, right)
}
