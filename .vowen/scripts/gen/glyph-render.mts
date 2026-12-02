import type { RepoGlyph } from './glyph-types.mts'
import {
  BRAND_GRADIENT_DEFS,
  BRAND_GRADIENT_FROM,
  BRAND_GRADIENT_TO,
  ICON_VIEWBOX_SQUARE,
  SHIELD_PATH,
  SVG_XMLNS,
} from './glyph-geometry.mts'

// The glyph's safe zone inside the shield, in the canonical 95×36 lockup space
// the shield path is authored in. Square, horizontally centered on the shield
// (bbox x 0–19.226, so centre x = 9.613). Sits ABOVE the shield's geometric
// centre (y 5.721–31.0, centre 18.36) because the shield tapers to a point at
// the bottom: a glyph on the geometric centre reads low and crowds the tip.
export const GLYPH_BOX_SIZE = 15.2
export const GLYPH_BOX_X = 2.013
export const GLYPH_BOX_Y = 9.2

/**
 * The two constructions of one mark. `transparent` is the shield floating on
 * whatever surface hosts it; `inverse` is the full-bleed plate with the shield
 * knocked out white. Both carry the same glyph — only the figure-ground swaps,
 * which is why `inverse` is a VARIANT in the brand grammar rather than a
 * separate mark.
 */
export type LogomarkVariant = 'inverse' | 'transparent'

export const LOGOMARK_VARIANTS: readonly LogomarkVariant[] = [
  'inverse',
  'transparent',
]

// How far a cutout mask reaches. Big enough for borrowed artwork authored in
// its own hundreds-of-units space, since a mask resolves in the part own
// coordinate system rather than the glyph square.
const MASK_REACH = 4000

export function glyphParts(glyph: RepoGlyph, fill: string): string {
  let defs = ''
  let out = ''
  for (let i = 0, { length } = glyph.parts; i < length; i += 1) {
    const part = glyph.parts[i]!
    const paths = part.paths
      .map(
        d =>
          `<path fill="${fill}" fill-rule="${part.fillRule ?? 'evenodd'}" d="${d}"/>`,
      )
      .join('')
    const attrs: string[] = []
    if (part.transform) {
      attrs.push(`transform="${part.transform}"`)
    }
    if (part.cutouts?.length) {
      const id = `glyph-cut-${i}`
      const holes = part.cutouts
        .map(d => `<path fill="#000000" d="${d}"/>`)
        .join('')
      // A cutout borrowed from elsewhere arrives in its own coordinate space,
      // so it needs placing the same way a borrowed path does.
      const shaped = part.cutoutTransform
        ? `<g transform="${part.cutoutTransform}">${holes}</g>`
        : holes
      // White shows, black hides. The rect has to cover everything the part
      // draws, and a mask is resolved in the part's OWN coordinate system -
      // the one its transform establishes, not the glyph's. Borrowed artwork
      // is authored in a space hundreds of units across, so a rect sized to
      // the 24-unit glyph square masked nearly all of it away and the part
      // rendered empty. Oversized costs nothing.
      defs +=
        `<mask id="${id}" maskUnits="userSpaceOnUse" x="${-MASK_REACH}" y="${-MASK_REACH}" width="${MASK_REACH * 2}" height="${MASK_REACH * 2}">` +
        `<rect x="${-MASK_REACH}" y="${-MASK_REACH}" width="${MASK_REACH * 2}" height="${MASK_REACH * 2}" fill="#ffffff"/>${shaped}</mask>`
      attrs.push(`mask="url(#${id})"`)
    }
    out += attrs.length ? `<g ${attrs.join(' ')}>${paths}</g>` : paths
  }
  return defs ? `<defs>${defs}</defs>${out}` : out
}

/**
 * The icon frame's numbers, parsed from the canonical viewBox string so the
 * inverse mark's full-bleed plate and its user-space gradient never drift from
 * the frame every other mark renders on. Pure; exported for tests.
 */
export function iconFrameBox(): {
  height: number
  width: number
  x: number
  y: number
} {
  const {
    0: x,
    1: y,
    2: width,
    3: height,
  } = ICON_VIEWBOX_SQUARE.split(' ').map(Number)
  return { height: height!, width: width!, x: x!, y: y! }
}

/**
 * Compose one repo logomark INVERSE: a full-bleed brand gradient, a solid white
 * shield, and the glyph showing the gradient through it.
 *
 * A mask cuts the glyph through the white shield, revealing the plate gradient.
 */
export function repoLogomarkInverseSvg(glyph: RepoGlyph): string {
  const box = iconFrameBox()
  const scale = GLYPH_BOX_SIZE / Number(glyph.viewBox.split(' ')[2])
  const gradient =
    `<linearGradient id="socket-brand-plate" gradientUnits="userSpaceOnUse" ` +
    `x1="${box.x}" y1="0" x2="${box.x + box.width}" y2="0">` +
    `<stop offset="0%" stop-color="${BRAND_GRADIENT_FROM}"/>` +
    `<stop offset="100%" stop-color="${BRAND_GRADIENT_TO}"/>` +
    `</linearGradient>`
  const paths = glyphParts(glyph, '#000000')
  return (
    `<svg ${SVG_XMLNS} viewBox="${ICON_VIEWBOX_SQUARE}" role="img" aria-label="${glyph.label}">` +
    `<defs>${gradient}<mask id="glyph-shield" maskUnits="userSpaceOnUse" x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}">` +
    `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" fill="#ffffff"/>` +
    `<g data-socket-layer="glyph" transform="translate(${GLYPH_BOX_X} ${GLYPH_BOX_Y}) scale(${scale.toFixed(5)})">${paths}</g></mask></defs>` +
    `<rect data-socket-layer="plate" x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" fill="url(#socket-brand-plate)"/>` +
    `<path data-socket-layer="shield" fill="#ffffff" mask="url(#glyph-shield)" d="${SHIELD_PATH}"/>` +
    `</svg>\n`
  )
}

export function repoLogomarkSvg(glyph: RepoGlyph): string {
  const paths = glyphParts(glyph, '#ffffff')
  const scale = GLYPH_BOX_SIZE / Number(glyph.viewBox.split(' ')[2])
  return (
    `<svg ${SVG_XMLNS} viewBox="${ICON_VIEWBOX_SQUARE}" role="img" aria-label="${glyph.label}">` +
    BRAND_GRADIENT_DEFS +
    `<path data-socket-layer="shield" fill="url(#socket-brand-gradient)" d="${SHIELD_PATH}"/>` +
    `<g data-socket-layer="glyph" transform="translate(${GLYPH_BOX_X} ${GLYPH_BOX_Y}) scale(${scale.toFixed(5)})">${paths}</g>` +
    `</svg>\n`
  )
}
