import assert from 'node:assert/strict'
import test from 'node:test'

import {
  agrees,
  chart,
  escapeText,
  packageText,
  splitCharts,
  unitText,
} from '../../../../.vowen/scripts/bench/charts.mts'
import type { Measurement } from '../../../../.vowen/scripts/bench/charts.mts'

function makeRow(overrides: Partial<Measurement> = {}): Measurement {
  return {
    category: 'identifiers',
    selector: '#main',
    milliseconds: [0.05, 0.25],
    errors: [null, null],
    ...overrides,
  }
}

test('escapeText escapes XML-significant characters', () => {
  assert.equal(
    escapeText('a & b < c > d "e"'),
    'a &amp; b &lt; c &gt; d &quot;e&quot;',
  )
})

test('unitText dims known unit suffixes and removes preceding whitespace', () => {
  assert.equal(
    unitText('12.5 ms and 100 μs at 50% (2×)'),
    '12.5<tspan class="unit">ms</tspan> and 100<tspan class="unit">μs</tspan> at 50<tspan class="unit">%</tspan> (2<tspan class="unit">×</tspan>)',
  )
  assert.equal(unitText('10msx stays plain'), '10msx stays plain')
})

test('packageText wraps built-in, custom, and scoped package names', () => {
  assert.equal(
    packageText('Compare NWSAPI, jsdom, @vowen/dom, Vowen 1.2, and Other', {
      names: ['Vowen 1.2.3'],
    }),
    'Compare <tspan class="package">nwsapi</tspan>, <tspan class="package">jsdom</tspan>, <tspan class="package">@vowen/dom</tspan>, <tspan class="package">vowen</tspan> 1.2, and Other',
  )
  assert.equal(
    packageText('jsdom alone'),
    '<tspan class="package">jsdom</tspan> alone',
  )
})

test('splitCharts groups measurements by category into chunks of four', () => {
  assert.deepEqual(splitCharts([]), [])
  const rows: Measurement[] = [
    makeRow({ category: 'a', selector: 's1' }),
    makeRow({ category: 'b', selector: 's2' }),
    makeRow({ category: 'a', selector: 's3' }),
    makeRow({ category: 'a', selector: 's4' }),
    makeRow({ category: 'a', selector: 's5' }),
    makeRow({ category: 'a', selector: 's6' }),
  ]
  const groups = splitCharts(rows)
  assert.equal(groups.length, 3)
  assert.equal(groups[0]?.name, 'a-1')
  assert.equal(groups[0]?.rows.length, 4)
  assert.equal(groups[1]?.name, 'a-2')
  assert.equal(groups[1]?.rows.length, 1)
  assert.equal(groups[2]?.name, 'b-1')
  assert.equal(groups[2]?.rows.length, 1)
})

test('chart validates row counts, engine counts, and measurements', async () => {
  await assert.rejects(chart('Empty', ['a'], [], 'prov'), RangeError)
  await assert.rejects(
    chart(
      'Too many',
      ['a', 'b'],
      [makeRow(), makeRow(), makeRow(), makeRow(), makeRow()],
      'prov',
    ),
    RangeError,
  )
  await assert.rejects(chart('No engines', [], [makeRow()], 'prov'), RangeError)
  await assert.rejects(
    chart('Mismatched ms', ['a'], [makeRow()], 'prov'),
    TypeError,
  )
  await assert.rejects(
    chart(
      'Mismatched errors',
      ['a', 'b'],
      [makeRow({ errors: [null] })],
      'prov',
    ),
    TypeError,
  )
  await assert.rejects(
    chart(
      'Error with value',
      ['a', 'b'],
      [makeRow({ milliseconds: [0.5, 0.6], errors: ['failed', null] })],
      'prov',
    ),
    TypeError,
  )
  await assert.rejects(
    chart(
      'Non-positive value',
      ['a', 'b'],
      [makeRow({ milliseconds: [0, 0.6] })],
      'prov',
    ),
    TypeError,
  )
  await assert.rejects(
    chart(
      'Non-finite value',
      ['a', 'b'],
      [makeRow({ milliseconds: [Number.POSITIVE_INFINITY, 0.6] })],
      'prov',
    ),
    TypeError,
  )
})

test('chart renders SVG with sub-ms and ms timings, null/error entries, and revision', async () => {
  const rows: Measurement[] = [
    makeRow({
      selector: 'div > span',
      milliseconds: [0.05, 1.5, null, null],
      errors: [null, null, 'syntax error', null],
    }),
    makeRow({
      selector: '.card',
      milliseconds: [12, 0.2, 0.8, 2.4],
      errors: [null, null, null, null],
    }),
    makeRow({
      selector: '[data-id="1"]',
      milliseconds: [0.5, 0.5, 0.9, 1.1],
      errors: [null, null, null, null],
    }),
    makeRow({
      selector: ':focus',
      milliseconds: [0.1, 0.3, 0.7, 3.0],
      errors: [null, null, null, null],
    }),
  ]
  const svg = await chart(
    'Basic & Selectors',
    ['Vowen', 'NWSAPI', 'Engine3', 'Engine4'],
    rows,
    'Fixture · `jsdom` v26 · 10ms',
    { revision: '2026-01-01 · abcdef12' },
  )
  assert.ok(svg.startsWith('<svg '))
  assert.ok(svg.endsWith('\n'))
  assert.ok(svg.includes('Basic &amp; Selectors'))
  assert.ok(svg.includes('50.00<tspan class="unit">μs</tspan>'))
  assert.ok(svg.includes('1.50<tspan class="unit">ms</tspan>'))
  assert.ok(svg.includes('syntax error'))
  assert.ok(svg.includes('not measured'))
  assert.ok(svg.includes('2026-01-01 · abcdef12'))
  assert.ok(svg.includes('font-weight:700'))
})

test('chart handles rows where all timings are null and omits revision when unset', async () => {
  const svg = await chart(
    'All Unmeasured',
    ['Vowen', 'NWSAPI'],
    [
      makeRow({
        milliseconds: [null, null],
        errors: ['unsupported', null],
      }),
    ],
    'Minimal fixture',
  )
  assert.ok(svg.includes('unsupported'))
  assert.ok(svg.includes('not measured'))
  assert.ok(!svg.includes('undefined'))
})

test('agrees compares element references and lengths', () => {
  const a = {} as Element
  const b = {} as Element
  const c = {} as Element
  assert.equal(agrees([a, b], [a, b]), true)
  assert.equal(agrees([a], [a, b]), false)
  assert.equal(agrees([a, b], [a, c]), false)
})
