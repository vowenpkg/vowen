import assert from 'node:assert/strict'
import test from 'node:test'

import { compactQueryChart } from '../../../../.vowen/scripts/bench/compact-query-chart.mts'
import type { QueryChartInput } from '../../../../.vowen/scripts/bench/query-chart.mts'

function makeValidInput(): QueryChartInput {
  return {
    names: ['Vowen', 'NWSAPI'],
    rows: [
      { selector: '#app', warm: [0.02, 0.08], cold: [0.1, 0.4] },
      { selector: '.btn', warm: [0.5, 0.25], cold: [2.0, 1.0] },
      { selector: 'div > a', warm: [0.05, 0.15], cold: [0.3, 0.9] },
      { selector: '[disabled]', warm: [0.01, 0.03], cold: [0.2, 0.6] },
    ],
    notes: [
      'First note line.',
      ['Measured on ', { code: 'jsdom' }, ' v26'],
      ['Vowen vs ', 'NWSAPI'],
    ],
  }
}

test('compactQueryChart validates names, rows, notes, and timings', async () => {
  const base = makeValidInput()
  await assert.rejects(
    compactQueryChart({
      ...base,
      names: ['OnlyOne'] as unknown as [string, string],
    }),
    /four measured queries and three notes/,
  )
  await assert.rejects(
    compactQueryChart({ ...base, rows: base.rows.slice(0, 3) }),
    /four measured queries and three notes/,
  )
  await assert.rejects(
    compactQueryChart({ ...base, notes: ['only one'] }),
    /four measured queries and three notes/,
  )
  await assert.rejects(
    compactQueryChart({
      ...base,
      rows: [
        { selector: '#app', warm: [0, 0.1], cold: [0.1, 0.2] },
        ...base.rows.slice(1),
      ],
    }),
    /four measured queries and three notes/,
  )
  await assert.rejects(
    compactQueryChart({
      ...base,
      rows: [
        { selector: '#app', warm: [0.1, 0.2], cold: [Number.NaN, 0.2] },
        ...base.rows.slice(1),
      ],
    }),
    /four measured queries and three notes/,
  )
  await assert.rejects(
    compactQueryChart({
      ...base,
      rows: [
        {
          selector: '#app',
          warm: [0.1] as unknown as [number, number],
          cold: [0.1, 0.2],
        },
        ...base.rows.slice(1),
      ],
    }),
    /four measured queries and three notes/,
  )
})

test('compactQueryChart renders SVG with default and custom metadata and faster/slower comparisons', async () => {
  const defaultSvg = await compactQueryChart(makeValidInput())
  assert.ok(defaultSvg.startsWith('<svg '))
  assert.ok(defaultSvg.endsWith('\n'))
  assert.ok(defaultSvg.includes('<title>First matches</title>'))
  assert.ok(defaultSvg.includes('faster'))
  assert.ok(defaultSvg.includes('slower'))
  assert.ok(defaultSvg.includes('First note line.'))
  assert.ok(defaultSvg.includes('<tspan class="code">jsdom</tspan>'))
  assert.ok(defaultSvg.includes('<tspan class="package">nwsapi</tspan>'))
  assert.ok(defaultSvg.includes('<tspan class="unit">ms</tspan>'))
  assert.ok(defaultSvg.includes('<tspan class="unit">μs</tspan>'))

  const customSvg = await compactQueryChart({
    ...makeValidInput(),
    title: 'Custom Highlights',
    description: 'Custom description text.',
  })
  assert.ok(customSvg.includes('<title>Custom Highlights</title>'))
  assert.ok(customSvg.includes('<desc>Custom description text.</desc>'))
})
