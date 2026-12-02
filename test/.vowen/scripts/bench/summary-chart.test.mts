import assert from 'node:assert/strict'
import test from 'node:test'

import type { Measurement } from '../../../../.vowen/scripts/bench/charts.mts'
import {
  geometricSpeedup,
  summaryChart,
  type SummaryMetric,
} from '../../../../.vowen/scripts/bench/summary-chart.mts'

function makeMeasurement(
  milliseconds: Array<number | null>,
  errors: Array<string | null> = [null, null],
): Measurement {
  return {
    category: 'basic',
    selector: 'div',
    milliseconds,
    errors,
  }
}

function makeMetrics(): SummaryMetric[] {
  return [
    {
      title: 'Cold query',
      detail: 'Fresh document parse',
      headline: '4.0× faster',
      values: [0.5, 2.0],
      labels: ['0.50ms', '2.00ms'],
    },
    {
      title: 'Warm query',
      detail: 'Repeated selector',
      headline: '2.5× faster',
      values: [0.04, 0.1],
      labels: ['40μs', '100μs'],
    },
    {
      title: 'Suite median',
      detail: 'All selectors combined',
      headline: '3.2× faster',
      values: [0.25, 0.8],
      labels: ['0.25ms', '0.80ms'],
    },
  ]
}

test('geometricSpeedup validates rows and computes geometric mean ratio', () => {
  assert.throws(
    () => geometricSpeedup([]),
    /Performance summary requires correct, positive timings/,
  )
  assert.throws(() =>
    geometricSpeedup([makeMeasurement([1, 2], ['err', null])]),
  )
  assert.throws(() => geometricSpeedup([makeMeasurement([1])]))
  assert.throws(() => geometricSpeedup([makeMeasurement([null, 2])]))
  assert.throws(() => geometricSpeedup([makeMeasurement([0, 2])]))
  assert.throws(() => geometricSpeedup([makeMeasurement([-1, 2])]))
  assert.throws(() => geometricSpeedup([makeMeasurement([Number.NaN, 2])]))
  assert.throws(() =>
    geometricSpeedup([makeMeasurement([1, Number.POSITIVE_INFINITY])]),
  )

  const speedup = geometricSpeedup([
    makeMeasurement([0.5, 1]),
    makeMeasurement([0.25, 2]),
  ])
  assert.ok(Math.abs(speedup - 4) < 1e-12)

  const slower = geometricSpeedup([makeMeasurement([4, 2])])
  assert.ok(Math.abs(slower - 0.5) < 1e-12)
})

test('summaryChart rejects invalid names, metrics, and notes counts or values', async () => {
  const validMetrics = makeMetrics()
  const validNotes = ['Note one', 'Meta 1', 'Meta 2']
  const validConfig = { names: ['Vowen', 'NWSAPI'] as [string, string] }

  await assert.rejects(
    () =>
      summaryChart(validMetrics, validNotes, {
        names: ['Vowen'] as unknown as [string, string],
      }),
    /three measured metrics and three notes/,
  )
  await assert.rejects(
    () => summaryChart(validMetrics.slice(0, 2), validNotes, validConfig),
    /three measured metrics and three notes/,
  )
  await assert.rejects(
    () => summaryChart(validMetrics, validNotes.slice(0, 2), validConfig),
    /three measured metrics and three notes/,
  )

  const badValueCount = makeMetrics()
  badValueCount[0] = {
    ...badValueCount[0]!,
    values: [1] as unknown as [number, number],
  }
  await assert.rejects(() =>
    summaryChart(badValueCount, validNotes, validConfig),
  )

  const badLabelCount = makeMetrics()
  badLabelCount[1] = {
    ...badLabelCount[1]!,
    labels: ['1ms'] as unknown as [string, string],
  }
  await assert.rejects(() =>
    summaryChart(badLabelCount, validNotes, validConfig),
  )

  for (const bad of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
    const badMetric = makeMetrics()
    badMetric[2] = { ...badMetric[2]!, values: [bad, 1] }
    await assert.rejects(() => summaryChart(badMetric, validNotes, validConfig))
  }
})

test('summaryChart renders default comparison heading and omits blank tagline/subtitle', async () => {
  const svg = await summaryChart(
    makeMetrics(),
    ['Vowen vs NWSAPI', 'Suite v1', 'Node 26'],
    {
      names: ['Vowen', 'NWSAPI'],
      tagline: '   ',
      subtitle: '   ',
    },
  )

  assert.equal(svg.endsWith('\n'), true)
  assert.match(svg, /<title>Vowen comparison<\/title>/)
  assert.doesNotMatch(svg, /class="chart-tagline"/)
  assert.doesNotMatch(svg, /y="90"/)
  assert.match(svg, /class="muted note"/)
  assert.match(svg, /class="muted note metadata"/)
})

test('summaryChart renders tagline default title, subtitle, and custom tagline separator', async () => {
  const withDefaultSeparator = await summaryChart(
    makeMetrics(),
    ['Vowen beats NWSAPI', 'Apple M3', 'macOS'],
    {
      names: ['Vowen', 'NWSAPI'],
      tagline: '3.2x overall',
      subtitle: 'Measured across Vowen & NWSAPI',
    },
  )

  assert.match(withDefaultSeparator, /<title>Vowen &gt; 3\.2x overall<\/title>/)
  assert.match(
    withDefaultSeparator,
    /<tspan class="chart-tagline"> &gt; 3\.2x overall<\/tspan>/,
  )
  assert.match(
    withDefaultSeparator,
    /<text x="48" y="90" class="muted">Measured across <tspan class="package">vowen<\/tspan> &amp; <tspan class="package">nwsapi<\/tspan><\/text>/,
  )

  const withCustomTitleAndSeparator = await summaryChart(
    makeMetrics(),
    ['Footer note', 'Date', 'Host'],
    {
      names: ['Vowen', 'NWSAPI'],
      title: 'DOM <Engine> & Speed',
      tagline: 'Summary',
      taglineSeparator: '—',
    },
  )

  assert.equal(withCustomTitleAndSeparator.endsWith('\n'), true)
  assert.match(
    withCustomTitleAndSeparator,
    /<title>DOM &lt;Engine&gt; &amp; Speed — Summary<\/title>/,
  )
  assert.match(
    withCustomTitleAndSeparator,
    /<tspan class="chart-tagline"> — Summary<\/tspan>/,
  )
})
