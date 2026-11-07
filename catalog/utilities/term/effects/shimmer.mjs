// MIT licensed. See LICENSE in the generated library.

/**
 * @file Shimmer animation engine — pure functions, zero deps. Animates a "wave"
 *   of color sweeping across a string. Designed for terminal spinners but the
 *   engine output is just `RGB[]`, so adapters can render to ANSI, SVG
 *   keyframes, Ink components, or anything else. The engine is one function:
 *   `frameColors(spec, length, frame) → RGB[]`. It is pure — same inputs
 *   produce the same output, no shared state. A {@link ShimmerSpec} bundles
 *   three orthogonal pieces:
 *
 *   1. `positionAt(frame)` — the wave's center at frame N (in char units; negative
 *      = off-screen left, > textLength = off-screen right). Built-ins:
 *      {@link ltrSweep}, {@link rtlSweep}, {@link bidirectionalSweep},
 *      {@link randomSweep}, {@link noSweep}.
 *   2. `kernel(signedDistance, ctx)` — given a char's signed distance from the
 *      wave center, produce its color. Built-ins: {@link blockKernel} for hard
 *      on/off and {@link smoothKernel} for a soft glow.
 *   3. `baseColor(i)` / `highlightColor(i)` — per-char palette anchors fed to the
 *      kernel as `ctx.baseColor` and `ctx.highlightColor`. Build these with
 *      {@link solidColor} for one color across every char, or {@link gradient}
 *      to cycle through a palette. Most callers don't build a spec by hand.
 *      {@link configToSpec} translates the flat {@link ShimmerConfig} (`{
 *      color, dir, speed, … }`) into a spec using sensible defaults. The
 *      spinner uses this internally. Adapters in `shimmer-terminal.ts` and
 *      `shimmer-keyframes.ts` consume the engine's `RGB[]` output and render it
 *      to ANSI escape sequences or SVG SMIL keyframes respectively.
 *
 * @example
 *   Smooth vowen-style shimmer over a single color:
 *   ```ts
 *   import { configToSpec, frameColors } from '@vowen/utilities/term/effects/shimmer'
 *   const spec = configToSpec({ color: [140, 82, 255], dir: 'ltr' }, 'Loading'.length)
 *   const colorsAtFrame0 = frameColors(spec, 7, 0)
 *   ```
 *
 * @example
 *   Discrete block shimmer with a rainbow gradient:
 *   ```ts
 *   import { configToSpec } from '@vowen/utilities/term/effects/shimmer'
 *   import { RAINBOW_GRADIENT } from '@vowen/utilities/term/themes/resolve'
 *   const spec = configToSpec(
 *   { color: RAINBOW_GRADIENT, dir: 'ltr', kernel: 'block' },
 *   'ultrathink'.length,
 *   )
 *   ```
 */

import { ArrayIsArray } from '../../primordials/array.mjs'

import { ErrorCtor } from '../../primordials/error.mjs'

import {
  MathAbs,
  MathCos,
  MathFloor,
  MathMax,
  MathMin,
  MathPI,
  MathRound,
} from '../../primordials/math.mjs'
// === Types ===

/**
 * RGB color tuple. Each channel is 0-255.
 */

/**
 * Ordered palette of RGB colors. Indexed via `i % length` in {@link gradient} so
 * palettes shorter than the text wrap.
 */

/**
 * Direction the wave sweeps.
 *
 * - `'ltr'` — wave moves left-to-right, restarts at left.
 * - `'rtl'` — wave moves right-to-left, restarts at right.
 * - `'bi'` — alternates LTR and RTL each cycle.
 * - `'random'` — re-rolls direction at each cycle boundary.
 * - `'none'` — wave never appears, so every char shows its base color.
 */

/**
 * Named timing and wave-shape profiles for status text.
 */

/**
 * Source-derived timing data for the supported text shimmer presets.
 * Claude Code's core renderer is not in Anthropic's public repository. Its
 * profile matches the locally installed 2.1.314 Bun executable and is not an
 * official specification.
 *
 * @see https://github.com/openai/codex/blob/67f0994b532b8740f14b5b738af7b7b2a915b1d6/codex-rs/tui/src/summary_shimmer.rs
 * @see https://github.com/anomalyco/opencode/blob/173f6c6dce7db669679625f6af93651ae66f16be/packages/tui/src/component/shimmer-text.tsx
 * @see https://github.com/anomalyco/opencode/blob/173f6c6dce7db669679625f6af93651ae66f16be/packages/tui/src/component/tab-pulse.tsx
 */
export const SHIMMER_PRESETS = {
  codex: {
    leadInMs: 600,
    sweepMs: 1000,
    cycleMs: 4000,
    minHalfWidth: 3,
    halfWidthRatio: 0.1,
  },
  claude: {
    observedVersion: '2.1.314',
    ltrTickMs: 50,
    rtlTickMs: 200,
    paddingChars: 10,
    halfWidth: 1,
    defaultDirection: 'ltr',
  },
  opencode: {
    cycleMs: 1200,
    headChars: 4,
    tailChars: 18,
    startPaddingChars: 4,
    endPaddingChars: 18,
    coastFraction: 0.2,
  },
}

/**
 * Context passed to a {@link Kernel} on each invocation. Holds the per-char base
 * and highlight colors so the kernel can blend between them.
 */

/**
 * A {@link Kernel} maps a char's signed distance from the wave center to a
 * color. Negative distance = wave hasn't reached this char yet; positive
 * distance = wave has passed it.
 */

/**
 * Functional shimmer specification — the full engine input. Built up from
 * three orthogonal pieces: a position generator, a kernel, and palette
 * functions. Any piece can be replaced independently.
 */

/**
 * User-facing flat shimmer config. Translated to a {@link ShimmerSpec} by
 * {@link configToSpec}. Pass a `ShimmerSpec` directly when you need full control
 * over the wave's curve.
 */

// === Constants ===

/**
 * Default base color used by {@link configToSpec} when `color` is omitted.
 * Socket purple — matches the spinner's default color.
 */
export const DEFAULT_BASE_COLOR = [140, 82, 255]

/**
 * Default highlight color used by {@link configToSpec} when `highlight` is
 * omitted. Pure white.
 */
export const WHITE = [255, 255, 255]

// === Palette helpers ===

/**
 * Build a position function for bidirectional motion: the wave does one
 * left-to-right pass, then one right-to-left pass, then loops.
 *
 * @default padding=2
 *
 * @param textLength Number of chars in the target string.
 * @param padding Off-screen chars on each side.
 */
export function bidirectionalSweep(textLength, padding = 2) {
  const cycle = textLength + 2 * padding
  const fullCycle = cycle * 2
  return frame => {
    const f = ((frame % fullCycle) + fullCycle) % fullCycle
    if (f < cycle) {
      return f - padding
    }
    return textLength + padding - 1 - (f - cycle)
  }
}

/**
 * Linearly interpolate between two RGB colors. `t` is clamped to [0, 1].
 *
 * @param a Color at `t=0`
 * @param b Color at `t=1`
 * @param t Blend factor; values outside [0, 1] are clamped.
 *
 * @returns Blended RGB with each channel rounded to integer
 */
export function blendRgb(a, b, t) {
  const k = t < 0 ? 0 : t > 1 ? 1 : t
  return [
    MathRound(a[0] + (b[0] - a[0]) * k),
    MathRound(a[1] + (b[1] - a[1]) * k),
    MathRound(a[2] + (b[2] - a[2]) * k),
  ]
}

/**
 * Discrete on/off kernel — each char is either fully `highlightColor` (within
 * `halfWidth` of the wave center) or fully `baseColor`. No blend.
 *
 * Matches claude-code's spinner behavior at `halfWidth=1` (a 3-char bright
 * zone: the char at the wave center plus its left and right neighbors).
 *
 * @default halfWidth=1
 *
 * @param halfWidth Chars on each side of the wave center to highlight.
 */
export function blockKernel(halfWidth = 1) {
  return (d, ctx) =>
    MathAbs(d) <= halfWidth ? ctx.highlightColor : ctx.baseColor
}

/**
 * Translate a flat {@link ShimmerConfig} into a {@link ShimmerSpec}. Applies
 * defaults for omitted fields; resolves `color` and `highlight` (which may be a
 * single RGB or a palette) into per-char palette functions.
 *
 * The spinner uses this internally; callers who only need the standard shape
 * can call this directly. `preset` is intentionally ignored here because this
 * API is frame-driven; use {@link configToTimedSpec} for elapsed-time presets.
 * Advanced callers can construct a `ShimmerSpec` by hand to plug in custom
 * kernels or position generators.
 */
export function configToSpec(config, textLength) {
  const dir = config.dir ?? 'ltr'
  const padding = config.padding ?? 2
  const speed = config.speed ?? 1 / 3
  const baseColor = resolvePalette(config.color, DEFAULT_BASE_COLOR)
  const highlightColor = resolvePalette(config.highlight, WHITE)
  const kernel =
    config.kernel === 'block'
      ? blockKernel(1)
      : smoothKernel(config.width ?? 2.5)
  // Caller passes integer frame counts; spec applies `speed` to convert to
  // shimmer steps. Speed=1/3 means 3 frames advance the wave by 1 char.
  const sweep = directionToSweep(dir, textLength, padding)
  return {
    positionAt: frame => sweep(frame * speed),
    kernel,
    baseColor,
    highlightColor,
  }
}

/**
 * Build a preset shimmer frame at an elapsed time. This keeps named timing
 * profiles usable by both the spinner and other renderers without hiding
 * elapsed-time behavior inside the frame-driven `configToSpec` API.
 */
export function configToTimedSpec(config, textLength, elapsedMs) {
  const presetName = config.preset ?? 'codex'
  const direction = config.dir ?? 'ltr'
  const spec = configToSpec(config, textLength)
  if (direction !== 'ltr' && direction !== 'rtl') {
    return spec
  }
  const elapsed = MathMax(elapsedMs, 0)
  let position = -Infinity
  let kernel = spec.kernel

  if (presetName === 'codex') {
    const preset = SHIMMER_PRESETS.codex
    const halfWidth = MathMax(
      textLength * preset.halfWidthRatio,
      preset.minHalfWidth,
    )
    if (elapsed >= preset.leadInMs) {
      const phase = (elapsed - preset.leadInMs) % preset.cycleMs
      if (phase < preset.sweepMs) {
        const forwardPosition =
          (phase / preset.sweepMs) * (textLength + 2 * halfWidth) - halfWidth
        position =
          direction === 'rtl' ? textLength - forwardPosition : forwardPosition
      }
    }
    kernel = (distance, context) => {
      const ratio = MathMin(MathAbs(distance) / halfWidth, 1)
      const intensity = 0.5 * (1 + MathCos(MathPI * ratio))
      return blendRgb(
        context.baseColor,
        context.highlightColor,
        0.5 + 0.5 * intensity,
      )
    }
  } else if (presetName === 'claude') {
    const preset = SHIMMER_PRESETS.claude
    const cycleChars = textLength + 2 * preset.paddingChars
    const tickMs = direction === 'rtl' ? preset.rtlTickMs : preset.ltrTickMs
    const tick = MathFloor(elapsed / tickMs) % cycleChars
    position =
      direction === 'rtl'
        ? textLength + preset.paddingChars - tick
        : tick - preset.paddingChars
    kernel = (distance, context) =>
      MathAbs(distance) <= preset.halfWidth
        ? context.highlightColor
        : context.baseColor
  } else {
    const preset = SHIMMER_PRESETS.opencode
    const phase = (elapsed % preset.cycleMs) / preset.cycleMs
    const eased = opencodeCoast(phase, preset.coastFraction)
    const forwardPosition =
      -preset.startPaddingChars +
      eased * (textLength + preset.startPaddingChars + preset.endPaddingChars)
    position =
      direction === 'rtl' ? textLength - 1 - forwardPosition : forwardPosition
    kernel = (distance, context) => {
      const directedDistance = direction === 'rtl' ? -distance : distance
      return blendRgb(
        context.baseColor,
        context.highlightColor,
        smootherStep(
          MathMin(
            MathMax(
              directedDistance > 0
                ? 1 - directedDistance / preset.headChars
                : 1 + directedDistance / preset.tailChars,
              0,
            ),
            1,
          ),
        ),
      )
    }
  }

  return {
    ...spec,
    positionAt: () => position,
    kernel,
    baseColor: spec.baseColor,
    highlightColor: spec.highlightColor,
  }
}

function opencodeCoast(value, ramp) {
  if (value < ramp) {
    return (value * value) / (2 * ramp * (1 - ramp))
  }
  if (value > 1 - ramp) {
    return 1 - ((1 - value) * (1 - value)) / (2 * ramp * (1 - ramp))
  }
  return (value - ramp / 2) / (1 - ramp)
}

function smootherStep(value) {
  return value * value * value * (value * (value * 6 - 15) + 10)
}

/**
 * Translate a {@link ShimmerDirection} string to its position-generator
 * function. Used by {@link configToSpec}; exported for callers that want to swap
 * kernel or palette while keeping the standard sweep mapping.
 */
export function directionToSweep(dir, textLength, padding) {
  switch (dir) {
    case 'rtl':
      return rtlSweep(textLength, padding)
    case 'bi':
      return bidirectionalSweep(textLength, padding)
    case 'random':
      return randomSweep(textLength, padding)
    case 'none':
      return noSweep()
    default:
      return ltrSweep(textLength, padding)
  }
}

/**
 * Compute per-character colors for a single frame. This is the engine.
 *
 * @example
 *   ;```ts
 *   const colors = frameColors(spec, 'Loading'.length, frameCounter)
 *   // colors[0] = the color of 'L' at this frame
 *   // colors[6] = the color of 'g' at this frame
 *   ```
 *
 * @param spec Functional shimmer specification.
 * @param textLength Number of chars to color.
 * @param frame Caller-controlled frame counter (any number; the position
 *   generator handles wrapping)
 *
 * @returns One RGB tuple per char index, in order
 */
export function frameColors(spec, textLength, frame) {
  const wavePos = spec.positionAt(frame)
  const out = []
  for (let i = 0; i < textLength; i++) {
    const ctx = {
      __proto__: null,
      baseColor: spec.baseColor(i),
      highlightColor: spec.highlightColor(i),
    }
    out.push(spec.kernel(i - wavePos, ctx))
  }
  return out
}

/**
 * Build a per-char palette function that cycles through a fixed palette: `(i)
 * => palette[i % palette.length]`.
 *
 * @throws {Error} If `palette` is empty
 */
export function gradient(palette) {
  if (palette.length === 0) {
    throw new ErrorCtor('gradient palette must not be empty')
  }
  return i => palette[i % palette.length]
}

/**
 * Build a position function for left-to-right motion: the wave starts at
 * `-padding`, off-screen to the left, advances by 1 per frame, exits at
 * `textLength + padding`, then wraps.
 *
 * @default padding=2
 *
 * @param textLength Number of chars in the target string.
 * @param padding Off-screen chars on each side.
 */
export function ltrSweep(textLength, padding = 2) {
  const cycle = textLength + 2 * padding
  return frame => (((frame % cycle) + cycle) % cycle) - padding
}

/**
 * Build a position function that hides the wave forever. Returns `-Infinity`
 * for every frame so the kernel always sees `signedDistance` > `halfWidth` and
 * produces base colors. Used by `configToSpec` when `dir: 'none'`.
 */
export function noSweep() {
  return () => -Infinity
}

/**
 * Build a position function that randomly picks LTR or RTL at each cycle
 * boundary. The PRNG is configurable (defaults to `Math.random`) so callers can
 * seed it for reproducible animations.
 *
 * @default padding=2, random=Math.random
 *
 * @param textLength Number of chars in the target string.
 * @param padding Off-screen chars on each side.
 * @param random PRNG returning [0, 1); defaults to `Math.random`
 */
export function randomSweep(textLength, padding = 2, random = Math.random) {
  const cycle = textLength + 2 * padding
  let dir = random() < 0.5 ? 'ltr' : 'rtl'
  let lastCycleIndex = 0
  return frame => {
    const f =
      ((frame % (cycle * 2 ** 30)) + cycle * 2 ** 30) % (cycle * 2 ** 30)
    const cycleIndex = MathFloor(f / cycle)
    if (cycleIndex !== lastCycleIndex) {
      dir = random() < 0.5 ? 'ltr' : 'rtl'
      lastCycleIndex = cycleIndex
    }
    const inCycle = f % cycle
    return dir === 'ltr'
      ? inCycle - padding
      : textLength + padding - 1 - inCycle
  }
}

/**
 * Resolve a {@link ShimmerConfig.color}-shaped input into a per-char palette
 * function. Accepts a single RGB tuple, an ordered palette, or `undefined` (in
 * which case `defaultColor` is used).
 *
 * Used internally by {@link configToSpec}; exported so callers can build partial
 * specs that share the same input-shape rules.
 */
export function resolvePalette(source, defaultColor) {
  if (source === undefined) {
    return solidColor(defaultColor)
  }
  if (ArrayIsArray(source[0])) {
    return gradient(source)
  }
  return solidColor(source)
}

/**
 * Build a position function for right-to-left motion: the wave starts at the
 * right edge, decreases by 1 per frame, exits at `-padding` left of char 0,
 * then wraps.
 *
 * @default padding=2
 *
 * @param textLength Number of chars in the target string.
 * @param padding Off-screen chars on each side.
 */
export function rtlSweep(textLength, padding = 2) {
  const cycle = textLength + 2 * padding
  return frame => textLength + padding - 1 - (((frame % cycle) + cycle) % cycle)
}

/**
 * Smooth blend kernel — char's color blends from `baseColor` toward
 * `highlightColor` as it approaches the wave center. Falloff curve is `(1 -
 * |d|/halfWidth)^falloff`, giving a soft glow with a wider radius than
 * `blockKernel`.
 *
 * Matches vowen's previous default at `halfWidth=2.5, falloff=2.5`.
 *
 * @default halfWidth=2.5, falloff=2.5
 *
 * @param halfWidth Chars on each side affected by the wave.
 * @param falloff Intensity exponent (higher = sharper peak)
 */
export function smoothKernel(halfWidth = 2.5, falloff = 2.5) {
  return (d, ctx) => {
    const dist = MathAbs(d)
    if (dist >= halfWidth) {
      return ctx.baseColor
    }
    const t = (1 - dist / halfWidth) ** falloff
    return blendRgb(ctx.baseColor, ctx.highlightColor, t)
  }
}

/**
 * Build a per-char palette function that returns the same color for every char
 * index. Useful when shimmering text with a single base color.
 */
export function solidColor(color) {
  return () => color
}
