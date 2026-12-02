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
import {
  compareSvgAppearance,
  imageSimilarityPasses,
  IMAGE_SIMILARITY_FLOOR,
} from '../images/appearance.mts'

import type { Config as SvgoConfig } from 'svgo'

// floatPrecision 2 is checked against the shared SSIM floor below for every
// optimize call. Cutting it lower risks visible raster regressions; bump a
// SPECIFIC caller's SVGO config to 3, SVGO's default, before lowering this.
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
export async function optimiseSvg(
  svg: string,
  options?: { preservePathData?: boolean | undefined } | undefined,
): Promise<string> {
  const opts = { __proto__: null, ...options } as typeof options
  const output = optimize(svg, {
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
  // Compare rendered pixels, not SVG text: serialization changes are harmless,
  // while any rendered color, geometry, or transparency regression must fail.
  const similarity = await compareSvgAppearance(svg, output)
  if (!imageSimilarityPasses(similarity)) {
    throw new Error(
      `SVGO changed the rendered SVG appearance (RGB ${similarity.rgb.toFixed(6)}, alpha ${similarity.alpha.toFixed(6)}, ${similarity.pixelDiffs} changed pixels; minimum SSIM ${IMAGE_SIMILARITY_FLOOR.toFixed(2)}).`,
    )
  }
  return output
}

// True when `svg` is already optimized (a fixpoint of optimiseSvg), ignoring
// trailing whitespace — some emitters write a trailing newline SVGO's output
// omits, which is cosmetic, not an un-trimmed path. The svgs-are-optimized
// check keys on this so a raw / un-optimized asset fails loud instead of
// shipping path bytes we know how to trim.
export async function isSvgOptimized(
  svg: string,
  options?: { preservePathData?: boolean | undefined } | undefined,
): Promise<boolean> {
  return (await optimiseSvg(svg, options)).trimEnd() === svg.trimEnd()
}
