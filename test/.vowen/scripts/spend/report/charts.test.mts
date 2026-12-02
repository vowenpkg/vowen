import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DITHER_RAMP,
  DRILL_BAND_PCT,
  ditherColumn,
  drillBands,
  renderLineChart,
  solidBar,
} from '../../../../../.vowen/scripts/spend/report/charts.mts'

test('constants expose the expected ramp and band width', () => {
  assert.deepEqual(DITHER_RAMP, ['░', '▒', '▓', '█'])
  assert.equal(DRILL_BAND_PCT, 5)
})

test('solidBar clamps out-of-range shares and renders solid fills', () => {
  assert.equal(solidBar(-0.5, 5), '·····')
  assert.equal(solidBar(0, 5), '·····')
  assert.equal(solidBar(0.5, 10), '█████·····')
  assert.equal(solidBar(1, 4), '████')
  assert.equal(solidBar(1.5, 4), '████')
  assert.equal(solidBar(0.5, 0), '')
})

test('ditherColumn renders bottom-up solid cells and partial boundary shades', () => {
  assert.deepEqual(ditherColumn(0, 3), [' ', ' ', ' '])
  assert.deepEqual(ditherColumn(-0.4, 3), [' ', ' ', ' '])
  assert.deepEqual(ditherColumn(1, 3), ['█', '█', '█'])
  assert.deepEqual(ditherColumn(1.4, 3), ['█', '█', '█'])
  assert.deepEqual(ditherColumn(0, 0), [])

  // height=4: exact=0.2 -> whole=0, partial=0.2 (<0.33 -> ░)
  assert.deepEqual(ditherColumn(0.05, 4), [' ', ' ', ' ', '░'])
  // height=4: exact=0.5 -> whole=0, partial=0.5 (>=0.33, <0.66 -> ▒)
  assert.deepEqual(ditherColumn(0.125, 4), [' ', ' ', ' ', '▒'])
  // height=4: exact=1.8 -> whole=1, partial=0.8 (>=0.66 -> ▓)
  assert.deepEqual(ditherColumn(0.45, 4), [' ', ' ', '▓', '█'])
})

test('renderLineChart handles empty, zero-peak, and multi-point series', () => {
  assert.deepEqual(renderLineChart([], 4), [])

  assert.deepEqual(
    renderLineChart(
      [
        { label: 'a', value: 0 },
        { label: 'b', value: 0 },
      ],
      2,
    ),
    ['  ', '  '],
  )

  assert.deepEqual(
    renderLineChart(
      [
        { label: 'd1', value: 10 },
        { label: 'd2', value: 5 },
        { label: 'd3', value: 0 },
      ],
      4,
    ),
    ['█  ', '█  ', '██ ', '██ '],
  )
})

test('drillBands buckets points in descending bands and drops empty bands', () => {
  assert.deepEqual(drillBands([]), [])

  const zeroPeak = drillBands([
    { label: 'a', value: 0 },
    { label: 'b', value: 0 },
  ])
  assert.equal(zeroPeak.length, 1)
  assert.equal(zeroPeak[0]?.fromPct, 0)
  assert.equal(zeroPeak[0]?.toPct, 5)
  assert.equal(zeroPeak[0]?.rows.length, 2)

  const bands = drillBands(
    [
      { label: 'low', value: 10 },
      { label: 'mid-a', value: 51 },
      { label: 'mid-b', value: 54 },
      { label: 'peak', value: 100 },
    ],
    5,
  )
  assert.deepEqual(
    bands.map(band => ({
      fromPct: band.fromPct,
      labels: band.rows.map(row => row.label),
      toPct: band.toPct,
    })),
    [
      { fromPct: 95, labels: ['peak'], toPct: 100 },
      { fromPct: 50, labels: ['mid-a', 'mid-b'], toPct: 55 },
      { fromPct: 10, labels: ['low'], toPct: 15 },
    ],
  )

  const wideBands = drillBands(
    [
      { label: 'low', value: 25 },
      { label: 'high', value: 100 },
    ],
    25,
  )
  assert.deepEqual(
    wideBands.map(band => [band.fromPct, band.toPct]),
    [
      [75, 100],
      [25, 50],
    ],
  )
})
