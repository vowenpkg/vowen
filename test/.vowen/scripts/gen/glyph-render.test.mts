import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BRAND_GRADIENT_DEFS,
  BRAND_GRADIENT_FROM,
  BRAND_GRADIENT_TO,
  ICON_VIEWBOX_SQUARE,
  SHIELD_PATH,
  SVG_XMLNS,
} from '../../../../.vowen/scripts/gen/glyph-geometry.mts'
import {
  GLYPH_BOX_SIZE,
  GLYPH_BOX_X,
  GLYPH_BOX_Y,
  LOGOMARK_VARIANTS,
  glyphParts,
  iconFrameBox,
  repoLogomarkInverseSvg,
  repoLogomarkSvg,
} from '../../../../.vowen/scripts/gen/glyph-render.mts'
import type { RepoGlyph } from '../../../../.vowen/scripts/gen/glyph-types.mts'

const SIMPLE_GLYPH: RepoGlyph = {
  label: 'Test glyph',
  parts: [
    {
      paths: ['M0 0h12v12H0z', 'M14 14h4v4h-4z'],
    },
  ],
  source: 'unit test',
  viewBox: '0 0 24 24',
}

const COMPLEX_GLYPH: RepoGlyph = {
  label: 'Complex glyph',
  parts: [
    {
      cutoutTransform: 'translate(2 2)',
      cutouts: ['M1 1h2v2H1z'],
      fillRule: 'nonzero',
      paths: ['M0 0h24v24H0z'],
      transform: 'translate(1 1) scale(0.9)',
    },
    {
      cutouts: ['M4 4h2v2H4z'],
      fillRule: 'evenodd',
      paths: ['M3 3h6v6H3z'],
    },
    {
      cutouts: [],
      paths: ['M10 10h2v2h-2z'],
    },
  ],
  source: 'unit test',
  viewBox: '0 0 48 48',
}

test('exports expected glyph placement constants and frame box', () => {
  assert.equal(GLYPH_BOX_SIZE, 15.2)
  assert.equal(GLYPH_BOX_X, 2.013)
  assert.equal(GLYPH_BOX_Y, 9.2)
  assert.deepEqual(LOGOMARK_VARIANTS, ['inverse', 'transparent'])

  const [x, y, width, height] = ICON_VIEWBOX_SQUARE.split(' ').map(Number)
  assert.deepEqual(iconFrameBox(), { height, width, x, y })
})

test('glyphParts renders plain paths without defs or group wrapper', () => {
  const rendered = glyphParts(SIMPLE_GLYPH, '#ffffff')
  assert.equal(
    rendered,
    '<path fill="#ffffff" fill-rule="evenodd" d="M0 0h12v12H0z"/><path fill="#ffffff" fill-rule="evenodd" d="M14 14h4v4h-4z"/>',
  )
  assert.equal(rendered.includes('<defs>'), false)
  assert.equal(rendered.includes('<g '), false)
})

test('glyphParts renders transforms, fillRule, and cutout masks with optional cutoutTransform', () => {
  const rendered = glyphParts(COMPLEX_GLYPH, '#000000')
  assert.ok(rendered.startsWith('<defs>'))
  assert.ok(
    rendered.includes('<mask id="glyph-cut-0" maskUnits="userSpaceOnUse"'),
  )
  assert.ok(rendered.includes('x="-4000" y="-4000" width="8000" height="8000"'))
  assert.ok(
    rendered.includes(
      '<g transform="translate(2 2)"><path fill="#000000" d="M1 1h2v2H1z"/></g>',
    ),
  )
  assert.ok(
    rendered.includes(
      '<g transform="translate(1 1) scale(0.9)" mask="url(#glyph-cut-0)"><path fill="#000000" fill-rule="nonzero" d="M0 0h24v24H0z"/></g>',
    ),
  )
  assert.ok(rendered.includes('<mask id="glyph-cut-1"'))
  assert.ok(
    rendered.includes(
      '<g mask="url(#glyph-cut-1)"><path fill="#000000" fill-rule="evenodd" d="M3 3h6v6H3z"/></g>',
    ),
  )
  // Empty cutouts array should not produce a third mask.
  assert.equal(rendered.includes('glyph-cut-2'), false)
  assert.ok(
    rendered.endsWith(
      '<path fill="#000000" fill-rule="evenodd" d="M10 10h2v2h-2z"/>',
    ),
  )
})

test('repoLogomarkSvg renders transparent variant with brand gradient shield and white glyph', () => {
  const svg = repoLogomarkSvg(SIMPLE_GLYPH)
  const scale = (GLYPH_BOX_SIZE / 24).toFixed(5)
  assert.ok(
    svg.startsWith(
      `<svg ${SVG_XMLNS} viewBox="${ICON_VIEWBOX_SQUARE}" role="img" aria-label="Test glyph">`,
    ),
  )
  assert.ok(svg.includes(BRAND_GRADIENT_DEFS))
  assert.ok(
    svg.includes(
      `<path data-socket-layer="shield" fill="url(#socket-brand-gradient)" d="${SHIELD_PATH}"/>`,
    ),
  )
  assert.ok(
    svg.includes(
      `<g data-socket-layer="glyph" transform="translate(${GLYPH_BOX_X} ${GLYPH_BOX_Y}) scale(${scale})">`,
    ),
  )
  assert.ok(svg.includes('fill="#ffffff"'))
  assert.ok(svg.endsWith('</svg>\n'))
})

test('repoLogomarkInverseSvg renders full-bleed plate gradient and masked white shield', () => {
  const svg = repoLogomarkInverseSvg(COMPLEX_GLYPH)
  const box = iconFrameBox()
  const scale = (GLYPH_BOX_SIZE / 48).toFixed(5)
  assert.ok(
    svg.startsWith(
      `<svg ${SVG_XMLNS} viewBox="${ICON_VIEWBOX_SQUARE}" role="img" aria-label="Complex glyph">`,
    ),
  )
  assert.ok(
    svg.includes(
      `<linearGradient id="socket-brand-plate" gradientUnits="userSpaceOnUse" x1="${box.x}" y1="0" x2="${box.x + box.width}" y2="0">`,
    ),
  )
  assert.ok(svg.includes(`stop-color="${BRAND_GRADIENT_FROM}"`))
  assert.ok(svg.includes(`stop-color="${BRAND_GRADIENT_TO}"`))
  assert.ok(
    svg.includes(
      `<mask id="glyph-shield" maskUnits="userSpaceOnUse" x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}">`,
    ),
  )
  assert.ok(
    svg.includes(
      `<g data-socket-layer="glyph" transform="translate(${GLYPH_BOX_X} ${GLYPH_BOX_Y}) scale(${scale})">`,
    ),
  )
  assert.ok(
    svg.includes(
      `<rect data-socket-layer="plate" x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" fill="url(#socket-brand-plate)"/>`,
    ),
  )
  assert.ok(
    svg.includes(
      `<path data-socket-layer="shield" fill="#ffffff" mask="url(#glyph-shield)" d="${SHIELD_PATH}"/>`,
    ),
  )
  assert.ok(svg.endsWith('</svg>\n'))
})
