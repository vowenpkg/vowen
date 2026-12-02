import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BRAND_GRADIENT_DEFS,
  BRAND_GRADIENT_FROM,
  BRAND_GRADIENT_TO,
  ICON_VIEWBOX_SQUARE,
  SHIELD_PATH,
  SMALL_BOLT_PATH,
  SVG_XMLNS,
} from '../../../../.vowen/scripts/gen/glyph-geometry.mts'

test('exports expected brand SVG geometry constants', () => {
  assert.ok(SHIELD_PATH.startsWith('M18.438 '))
  assert.ok(SMALL_BOLT_PATH.startsWith('M9.886 '))
  assert.equal(ICON_VIEWBOX_SQUARE, '-6.5265 2.221 32.279 32.279')
  assert.equal(SVG_XMLNS, 'xmlns="http://www.w3.org/2000/svg"')
  assert.equal(BRAND_GRADIENT_FROM, '#ff00aa')
  assert.equal(BRAND_GRADIENT_TO, '#8c50ff')
  assert.ok(BRAND_GRADIENT_DEFS.includes(`stop-color="${BRAND_GRADIENT_FROM}"`))
  assert.ok(BRAND_GRADIENT_DEFS.includes(`stop-color="${BRAND_GRADIENT_TO}"`))
})
