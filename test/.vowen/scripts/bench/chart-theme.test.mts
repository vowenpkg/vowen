import assert from 'node:assert/strict'
import test from 'node:test'

import {
  chartBackground,
  chartColors,
  chartFrame,
  chartTextStyles,
  codeFont,
  noteCodeFont,
  noteFont,
  queryStateNote,
} from '../../../../.vowen/scripts/bench/chart-theme.mts'

test('chart-theme exports shared typography, colors, and background', () => {
  assert.match(queryStateNote, /Cold queries.*Warm queries/)
  assert.match(noteFont, /^16px /)
  assert.match(codeFont, /^18px /)
  assert.match(noteCodeFont, /^16px /)
  assert.equal(chartColors.length, 3)
  for (const pair of chartColors) {
    assert.equal(pair.length, 2)
    assert.match(pair[0]!, /^#[0-9a-f]{6}$/i)
    assert.match(pair[1]!, /^#[0-9a-f]{6}$/i)
  }
  assert.ok(chartTextStyles.includes('.chart-title'))
  assert.ok(chartBackground.includes('linearGradient id="bg"'))
})

test('chartFrame renders outer and inner rounded rects for the given height', () => {
  const svg = chartFrame(720)
  assert.ok(svg.includes('width="1100" height="720"'))
  assert.ok(svg.includes('width="1099" height="719"'))
})
