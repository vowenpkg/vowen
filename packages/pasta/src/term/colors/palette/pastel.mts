// MIT licensed. See LICENSE in the generated library.

/**
 * @file Pastel rank-color palette — maps 0-based performance ranks
 *   (fastest -> slowest) to a soft pastel spectrum for both 24-bit ANSI
 *   terminal output and SVG charts.
 */

export const PASTEL_RANK_HEX = [
  '#6ee7b7', // pastel mint green (fastest)
  '#86efac', // pastel light green
  '#a7f3d0', // pastel sage green
  '#fde68a', // pastel lemon yellow
  '#fed7aa', // pastel peach
  '#fbcfe8', // pastel pink
  '#fda4af', // pastel coral rose (slowest)
]

/**
 * Resolve the pastel hex color for a 0-based `rank` out of `count` items.
 */
export function pastelRankHex(rank, count) {
  if (count <= 1) {
    return PASTEL_RANK_HEX[0]
  }
  const idx = Math.round((rank / (count - 1)) * (PASTEL_RANK_HEX.length - 1))
  return PASTEL_RANK_HEX[
    Math.min(Math.max(idx, 0), PASTEL_RANK_HEX.length - 1)
  ]
}

/**
 * Build a 24-bit ANSI foreground colorizer for a `#rrggbb` hex string.
 */
export function pastelColorizer(hex) {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  const prefix = `\x1b[38;2;${r};${g};${b}m`
  return s => `${prefix}${s}\x1b[39m`
}

/**
 * Format `text` (optionally prefixed with `● `) in the pastel rank color for
 * `(rank, count)`, respecting `NO_COLOR`.
 */
export function formatPastelRank(text, rank, count, options) {
  const label = options?.dot ? `● ${text}` : text
  const noColor = options?.noColor ?? Boolean(process.env['NO_COLOR'])
  if (noColor) {
    return label
  }
  return pastelColorizer(pastelRankHex(rank, count))(label)
}
