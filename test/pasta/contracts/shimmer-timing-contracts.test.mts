import { expect, it } from 'vitest'
import {
  blendRgb,
  blockKernel,
  configToSpec,
  configToTimedSpec,
  frameColors,
  gradient,
  resolvePalette,
} from '../../../packages/pasta/src/term/effects/shimmer.mts'
import {
  ansiTruecolor,
  colorsToAnsi,
  renderFrame,
} from '../../../packages/pasta/src/term/effects/shimmer/terminal.mts'
const colors = { color: [0, 0, 0], highlight: [100, 100, 100] }
const context = { baseColor: [0, 0, 0], highlightColor: [100, 100, 100] }

it('clamps interpolation, selects hard block boundaries and wraps caller palettes', () => {
  expect(blendRgb([0, 10, 20], [100, 110, 120], -1)).toEqual([0, 10, 20])
  expect(blendRgb([0, 10, 20], [100, 110, 120], 2)).toEqual([100, 110, 120])
  const kernel = blockKernel()
  expect(kernel(-1, context)).toBe(context.highlightColor)
  expect(kernel(2, context)).toBe(context.baseColor)
  expect(
    configToSpec({ ...colors, kernel: 'block' }, 3).kernel(0, context),
  ).toBe(context.highlightColor)
  const red = [255, 0, 0]
  const blue = [0, 0, 255]
  const palette = resolvePalette([red, blue], [0, 0, 0])
  expect([palette(0), palette(1), palette(2)]).toEqual([red, blue, red])
  expect(() => gradient([])).toThrow('gradient palette must not be empty')
})

it('keeps the timed default sweep offscreen during lead-in and pause and centers it halfway through the sweep', () => {
  expect(configToTimedSpec({}, 10, -1).positionAt(99)).toBe(-Infinity)
  expect(configToTimedSpec(colors, 10, 599).positionAt(99)).toBe(-Infinity)
  const middle = configToTimedSpec(colors, 10, 1100)
  expect(middle.positionAt(0)).toBe(5)
  expect(middle.positionAt(999)).toBe(5)
  expect(middle.kernel(0, context)).toEqual([100, 100, 100])
  expect(middle.kernel(3, context)).toEqual([50, 50, 50])
  expect(frameColors(middle, 10, 0)[5]).toEqual([100, 100, 100])
  expect(configToTimedSpec(colors, 10, 1600).positionAt(0)).toBe(-Infinity)
  expect(
    configToTimedSpec({ ...colors, dir: 'rtl' }, 10, 850).positionAt(0),
  ).toBe(9)
})

it('uses separate forward and reverse tick schedules for the discrete timed preset', () => {
  const forward = configToTimedSpec({ ...colors, preset: 'claude' }, 10, 500)
  const reverse = configToTimedSpec(
    { ...colors, preset: 'claude', dir: 'rtl' },
    10,
    2200,
  )
  expect(forward.positionAt(0)).toBe(0)
  expect(reverse.positionAt(0)).toBe(9)
  expect(forward.kernel(1, context)).toEqual([100, 100, 100])
  expect(forward.kernel(2, context)).toEqual([0, 0, 0])
})

it('accelerates and decelerates the coast preset and respects the asymmetric glow in both directions', () => {
  expect(
    configToTimedSpec({ ...colors, preset: 'opencode' }, 10, 0).positionAt(0),
  ).toBe(-4)
  expect(
    configToTimedSpec({ ...colors, preset: 'opencode' }, 10, 120).positionAt(0),
  ).toBeCloseTo(-3, 12)
  expect(
    configToTimedSpec({ ...colors, preset: 'opencode' }, 10, 600).positionAt(0),
  ).toBe(12)
  expect(
    configToTimedSpec({ ...colors, preset: 'opencode' }, 10, 1080).positionAt(
      0,
    ),
  ).toBe(27)
  const forward = configToTimedSpec({ ...colors, preset: 'opencode' }, 10, 600)
  const reverse = configToTimedSpec(
    { ...colors, preset: 'opencode', dir: 'rtl' },
    10,
    600,
  )
  expect(reverse.positionAt(0)).toBe(-3)
  expect(forward.kernel(0, context)).toEqual([100, 100, 100])
  expect(forward.kernel(2, context)).toEqual([50, 50, 50])
  expect(forward.kernel(-9, context)).toEqual([50, 50, 50])
  expect(forward.kernel(4, context)).toEqual([0, 0, 0])
  expect(reverse.kernel(-2, context)).toEqual([50, 50, 50])
  expect(reverse.kernel(9, context)).toEqual([50, 50, 50])
})

it('keeps frame-based directions usable when they have no elapsed-time preset', () => {
  expect(
    configToTimedSpec({ ...colors, dir: 'bi' }, 10, 500).positionAt(3),
  ).toBe(-1)
  expect(
    configToTimedSpec({ ...colors, dir: 'none' }, 10, 500).positionAt(3),
  ).toBe(-Infinity)
})

it('renders exact truecolor escapes per Unicode code point and leaves an uncolored tail intact', () => {
  expect(ansiTruecolor([1, 2, 3])).toBe('\x1b[38;2;1;2;3m')
  expect(colorsToAnsi('A😀B', [[1, 2, 3]])).toBe('\x1b[38;2;1;2;3mA\x1b[0m😀B')
  expect(colorsToAnsi('', [])).toBe('')
  const spec = {
    positionAt: () => 0,
    baseColor: () => [0, 0, 0],
    highlightColor: () => [1, 2, 3],
    kernel: (_distance, supplied) => supplied.highlightColor,
  }
  expect(renderFrame(spec, 'A😀', 0)).toBe(
    '\x1b[38;2;1;2;3mA\x1b[0m\x1b[38;2;1;2;3m😀\x1b[0m',
  )
})
