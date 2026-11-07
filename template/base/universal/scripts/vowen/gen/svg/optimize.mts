/*
 * @file Single source of SVG optimization for every SVG the repo emits. Wraps
 *   SVGO's `convertPathData` — round coords to `floatPrecision`, collapse
 *   collinear points to `H`/`V`, drop redundant zeros/whitespace (the ~biggest
 *   path-data win) — behind a conservative plugin set that leaves structure and
 *   `url(#…)` gradient refs intact (no `cleanupIds` / `removeUselessDefs`).
 *
 *   `optimiseSvg` is the canonical pass; every gen script runs its output
 *   through it and the `svgs-are-optimized` check gates that no un-optimized SVG
 *   lands. `optimiseSvg` is idempotent, so an optimized SVG is a fixpoint —
 *   `isSvgOptimized` is exactly that fixpoint test.
 */

import { optimize } from 'svgo'

import type { Config as SvgoConfig } from 'svgo'

// floatPrecision 2 is render-verified lossless for this repo's icons. Cutting it
// lower risks visible raster regressions; bump a SPECIFIC caller's SVGO config
// to 3, SVGO's default, before lowering this shared value.
export const SVG_FLOAT_PRECISION = 2

export const SVGO_CONFIG: SvgoConfig = {
  js2svg: { indent: 0, pretty: false },
  multipass: true,
  plugins: [
    'removeComments',
    'removeMetadata',
    'cleanupAttrs',
    'cleanupNumericValues',
    {
      name: 'convertPathData',
      params: {
        applyTransforms: false,
        floatPrecision: SVG_FLOAT_PRECISION,
        // svgo 4's typedef narrows makeArcs to the thresholds object, but the
        // plugin treats any falsy value as "don't synthesize arcs"
        // (convertPathData.js destructures a default then gates on
        // `if (makeArcs)`). There is no typed off-switch, so cast the
        // documented runtime value.
        // svgo's typedef has no off-switch for makeArcs; the plugin gates on
        // falsiness at runtime, so the asserted `false` is the documented
        // disable value.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- quirk
        makeArcs: false as unknown as { threshold: number; tolerance: number },
      },
    },
    'removeEmptyContainers',
  ],
}

// The canonical optimization pass. Idempotent — re-running on its own output is
// a no-op, multipass converges, which is what makes isSvgOptimized a valid
// fixpoint gate.
export function optimiseSvg(
  svg: string,
  options?: { preservePathData?: boolean | undefined } | undefined,
): string {
  const opts = { __proto__: null, ...options } as typeof options
  return optimize(svg, {
    ...SVGO_CONFIG,
    // `convertPathData` rewrites every `d` attribute: it rounds coordinates to
    // SVG_FLOAT_PRECISION, drops redundant segments, and swaps curve commands
    // for shorter equivalents. That is the biggest win on an icon and the only
    // plugin here that can move a rendered pixel, so a caller that needs the
    // geometry byte-exact drops it via `preservePathData`. It is also the one
    // plugin that is not reliably idempotent, which matters because
    // `isSvgOptimized` asserts a fixpoint: rounding can keep nudging output
    // across runs.
    //
    // Defaulted to []: `exactOptionalPropertyTypes` rejects an explicit
    // undefined for an optional property, and `?.filter` can produce one.
    plugins:
      (opts?.preservePathData
        ? SVGO_CONFIG.plugins?.filter(
            plugin =>
              typeof plugin === 'string' || plugin.name !== 'convertPathData',
          )
        : SVGO_CONFIG.plugins) ?? [],
  }).data
}

// True when `svg` is already optimized (a fixpoint of optimiseSvg), ignoring
// trailing whitespace — some emitters write a trailing newline SVGO's output
// omits, which is cosmetic, not an un-trimmed path. The svgs-are-optimized
// check keys on this so a raw / un-optimized asset fails loud instead of
// shipping path bytes we know how to trim.
export function isSvgOptimized(
  svg: string,
  options?: { preservePathData?: boolean | undefined } | undefined,
): boolean {
  return optimiseSvg(svg, options).trimEnd() === svg.trimEnd()
}
