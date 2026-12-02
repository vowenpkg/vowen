import assert from 'node:assert/strict'
import test from 'node:test'

import * as glyphTypes from '../../../../.vowen/scripts/gen/glyph-types.mts'
import type {
  GlyphPart,
  RepoGlyph,
} from '../../../../.vowen/scripts/gen/glyph-types.mts'

test('glyph-types module loads and types accept full and minimal shapes', () => {
  assert.deepEqual(Object.keys(glyphTypes), [])

  const minimalPart: GlyphPart = {
    paths: ['M0 0h10v10H0z'],
  }
  const fullPart: GlyphPart = {
    cutouts: ['M2 2h4v4H2z'],
    cutoutTransform: 'translate(1 1)',
    fillRule: 'nonzero',
    paths: ['M0 0h24v24H0z'],
    transform: 'scale(0.5)',
  }
  const glyph: RepoGlyph = {
    label: 'Vowen mark',
    parts: [minimalPart, fullPart],
    source: 'Derived from test geometry',
    viewBox: '0 0 24 24',
  }

  assert.equal(glyph.label, 'Vowen mark')
  assert.equal(glyph.parts.length, 2)
  assert.equal(glyph.parts[1]?.fillRule, 'nonzero')
  assert.equal(glyph.viewBox, '0 0 24 24')
})
