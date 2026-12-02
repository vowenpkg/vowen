export interface CalibrationMetrics {
  readonly agreement: number
  readonly agreementSamples: number
  readonly falsePositiveRate: number
  readonly precision: number
  readonly recall: number
}

export interface CalibrationProbabilityObservation {
  readonly actual: boolean
  readonly probability: number
}

export function calibrationBrierScore(
  observations: readonly CalibrationProbabilityObservation[],
): number {
  let total = 0
  for (let index = 0, { length } = observations; index < length; index += 1) {
    const observation = observations[index]!
    total += (observation.probability - Number(observation.actual)) ** 2
  }
  return calibrationRatio(total, observations.length)
}

export function calibrationExpectedError(
  observations: readonly CalibrationProbabilityObservation[],
  options?: { binCount?: number | undefined } | undefined,
): number {
  const configuration = { __proto__: null, ...options }
  const { binCount = 10 } = configuration

  if (!Number.isInteger(binCount) || binCount < 1) {
    throw new TypeError('Calibration bin count must be a positive integer')
  }
  const bins: Array<{ actual: number; count: number; probability: number }> =
    Array.from({ length: binCount }, () => ({
      __proto__: null,
      actual: 0,
      count: 0,
      probability: 0,
    }))
  for (let index = 0, { length } = observations; index < length; index += 1) {
    const observation = observations[index]!
    const bin =
      bins[
        Math.min(binCount - 1, Math.floor(observation.probability * binCount))
      ]!
    bin.actual += Number(observation.actual)
    bin.count += 1
    bin.probability += observation.probability
  }
  let error = 0
  for (let index = 0; index < binCount; index += 1) {
    const bin = bins[index]!
    if (bin.count > 0) {
      error +=
        (bin.count / observations.length) *
        Math.abs(bin.probability / bin.count - bin.actual / bin.count)
    }
  }
  return error
}

export function calibrationRatio(
  numerator: number,
  denominator: number,
): number {
  return denominator === 0 ? 0 : numerator / denominator
}

export function calibrationWilsonLowerBound(
  successes: number,
  samples: number,
): number {
  if (samples === 0) {
    return 0
  }
  const z = 1.96
  const probability = successes / samples
  const zSquared = z * z
  const denominator = 1 + zSquared / samples
  const centre = probability + zSquared / (2 * samples)
  const margin =
    z *
    Math.sqrt(
      (probability * (1 - probability) + zSquared / (4 * samples)) / samples,
    )
  return (centre - margin) / denominator
}

export function reviewCalibrationMetrics(
  samples: ReadonlyArray<{
    readonly actual: boolean
    readonly predicted: boolean
    readonly repeated?: boolean | undefined
  }>,
): CalibrationMetrics {
  let tp = 0
  let fp = 0
  let fn = 0
  let tn = 0
  let agreement = 0
  let agreementSamples = 0
  for (let index = 0, { length } = samples; index < length; index += 1) {
    const sample = samples[index]!
    if (sample.actual && sample.predicted) {
      tp += 1
    }
    if (!sample.actual && sample.predicted) {
      fp += 1
    }
    if (sample.actual && !sample.predicted) {
      fn += 1
    }
    if (!sample.actual && !sample.predicted) {
      tn += 1
    }
    if (sample.repeated !== undefined) {
      agreementSamples += 1
      agreement += Number(sample.repeated)
    }
  }
  return {
    agreement: calibrationRatio(agreement, agreementSamples),
    agreementSamples,
    falsePositiveRate: calibrationRatio(fp, fp + tn),
    precision: calibrationRatio(tp, tp + fp),
    recall: calibrationRatio(tp, tp + fn),
  }
}
