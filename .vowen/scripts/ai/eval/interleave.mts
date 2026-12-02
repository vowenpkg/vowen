export function interleavedBenchmarkOrder(
  classifierIds: readonly string[],
  caseIds: readonly string[],
  options?: { repeats?: number | undefined } | undefined,
): Array<{
  classifierId: string
  caseId: string
  repeat: number
  order: number
}> {
  const configuration = { __proto__: null, ...options }
  const { repeats = 3 } = configuration

  if (!Number.isSafeInteger(repeats) || repeats < 3) {
    throw new Error('Classifier benchmarks require at least three repeats')
  }
  if (classifierIds.length === 0 || caseIds.length === 0) {
    throw new Error('Classifier benchmarks require classifiers and cases')
  }
  const result: Array<{
    classifierId: string
    caseId: string
    repeat: number
    order: number
  }> = []
  let order = 0
  for (let repeat = 0; repeat < repeats; repeat += 1) {
    for (const caseId of caseIds) {
      const rotated = classifierIds.map(
        (_, index) => classifierIds[(index + repeat) % classifierIds.length]!,
      )
      for (let index = 0, { length } = rotated; index < length; index += 1) {
        result.push({
          classifierId: rotated[index]!,
          caseId,
          repeat,
          order: order++,
        })
      }
    }
  }
  return result
}
