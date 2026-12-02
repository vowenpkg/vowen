import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  captureSvgFrames,
  compareSvgAppearance,
  countExactRgbaDiffs,
  isAnimatedSvg,
  materializeSvgFrameAtTime,
  sampleSvgAnimationTimes,
  svgAppearancePasses,
} from '../../../../../.vowen/scripts/gen/images/appearance.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../..',
)

test('compareSvgAppearance enforces BlazeDiff threshold-0 exact RGBA equality down to 1/255 channel delta', async () => {
  const base =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#1e88e5"/></svg>'
  const oneBitShift =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#1e88e6"/></svg>'

  const identical = await compareSvgAppearance(base, base)
  assert.equal(svgAppearancePasses(identical), true)
  assert.equal(identical.exactRgbaEqual, true)
  assert.equal(identical.exactPixelDiffs, 0)
  assert.equal(identical.pixelDiffs, 0)
  assert.equal(identical.framesCompared, 1)

  const drifted = await compareSvgAppearance(base, oneBitShift)
  assert.equal(svgAppearancePasses(drifted), false)
  assert.equal(drifted.exactRgbaEqual, false)
  assert.equal(drifted.exactPixelDiffs, 16 * 16)
  assert.equal(drifted.pixelDiffs, 16 * 16)
  assert.equal(drifted.failedFrameIndex, 0)
})

test('compareSvgAppearance captures CSS @keyframes frames and catches regressions hidden on later frames', async () => {
  const makeAnimated = (frame1Fill: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><style>
@keyframes f0 { 0% { opacity: 1 } 50% { opacity: 1 } 50.01% { opacity: 0 } 100% { opacity: 0 } }
.f0 { animation: f0 2s step-end infinite; opacity: 0 }
@keyframes f1 { 0% { opacity: 0 } 50% { opacity: 0 } 50.01% { opacity: 1 } 100% { opacity: 1 } }
.f1 { animation: f1 2s step-end infinite; opacity: 0 }
.f0 { opacity: 1 }
</style><g class="f0"><rect width="16" height="16" fill="#1e88e5"/></g><g class="f1"><rect width="16" height="16" fill="${frame1Fill}"/></g></svg>`

  const reference = makeAnimated('#28c840')
  const brokenFrame1 = makeAnimated('#ff5f57')

  assert.equal(isAnimatedSvg(reference), true)
  const times = sampleSvgAnimationTimes(reference)
  assert.equal(times.length, 2)

  const frames = captureSvgFrames(reference)
  assert.equal(frames.length, 2)
  assert.ok(countExactRgbaDiffs(frames[0]!.image, frames[1]!.image) > 0)

  const same = await compareSvgAppearance(reference, reference)
  assert.equal(svgAppearancePasses(same), true)
  assert.equal(same.framesCompared, 2)

  const diffed = await compareSvgAppearance(reference, brokenFrame1)
  assert.equal(svgAppearancePasses(diffed), false)
  assert.equal(diffed.exactRgbaEqual, false)
  assert.equal(diffed.framesCompared, 2)
  assert.equal(diffed.failedFrameIndex, 1)
  assert.ok(diffed.exactPixelDiffs > 0)
})

test('compareSvgAppearance captures SMIL <animate> frames and detects mid-animation divergence', async () => {
  const makeSmil = (toOpacity: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#ffffff"/><rect width="16" height="16" fill="#000000" opacity="0"><animate attributeName="opacity" from="0" to="${toOpacity}" dur="1s" fill="freeze"/></rect></svg>`

  const ref = makeSmil('1')
  const mutated = makeSmil('0.5')

  assert.equal(isAnimatedSvg(ref), true)
  const midSvg = materializeSvgFrameAtTime(ref, 500)
  assert.match(midSvg, /opacity="0\.5"/u)

  const same = await compareSvgAppearance(ref, ref)
  assert.equal(svgAppearancePasses(same), true)
  assert.ok(same.framesCompared >= 3)

  const diffed = await compareSvgAppearance(ref, mutated)
  assert.equal(svgAppearancePasses(diffed), false)
  assert.equal(diffed.exactRgbaEqual, false)
  assert.ok(diffed.exactPixelDiffs > 0)
})

test('captures all 3 distinct frames from the repo termless animated SVG snapshot', async () => {
  const animatedPath = path.join(
    REPO_ROOT,
    'test/snapshots/termless/setup-80x24-animated.svg',
  )
  const svg = readFileSync(animatedPath, 'utf8')
  assert.equal(isAnimatedSvg(svg), true)

  const frames = captureSvgFrames(svg)
  assert.equal(frames.length, 3)
  assert.ok(countExactRgbaDiffs(frames[0]!.image, frames[1]!.image) > 0)
  assert.ok(countExactRgbaDiffs(frames[1]!.image, frames[2]!.image) > 0)

  const selfCheck = await compareSvgAppearance(svg, svg)
  assert.equal(svgAppearancePasses(selfCheck), true)
  assert.equal(selfCheck.framesCompared, 3)
  assert.equal(selfCheck.exactRgbaEqual, true)
})
