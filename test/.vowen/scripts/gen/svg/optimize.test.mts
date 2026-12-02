import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isSvgOptimized,
  optimiseSvg,
} from '../../../../../.vowen/scripts/gen/svg/optimize.mts'

test('optimiseSvg reaches an idempotent output', async () => {
  const input =
    '<svg xmlns="http://www.w3.org/2000/svg"><!-- note --><path d="M 0.12345 0.6789 L 1.234 2.345"/></svg>'
  const optimized = await optimiseSvg(input)
  assert.notEqual(optimized, input)
  assert.equal(await isSvgOptimized(optimized), true)
})

test('isSvgOptimized ignores trailing whitespace', async () => {
  const optimized = await optimiseSvg(
    '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1v1z"/></svg>',
  )
  assert.equal(await isSvgOptimized(`${optimized}\n  `), true)
})

test('optimiseSvg can preserve path data while minimizing the rest', async () => {
  const pathData = 'M 0.12345 0.6789 L 1.234 2.345'
  const input = `<svg xmlns="http://www.w3.org/2000/svg"><!-- note --><path d="${pathData}"/></svg>`
  const optimized = await optimiseSvg(input, { preservePathData: true })
  assert.notEqual(optimized, input)
  assert.ok(optimized.includes(`d="${pathData}"`))
  assert.equal(
    await isSvgOptimized(optimized, { preservePathData: true }),
    true,
  )
})

test('optimiseSvg throws when optimization degrades rendered appearance', async () => {
  const input =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0.01 0.01" width="64" height="64"><path fill="#000" d="M 0 0 L 0.004 0 L 0.004 0.004 L 0 0.004 Z"/></svg>'
  await assert.rejects(
    () => optimiseSvg(input),
    /SVGO changed the rendered SVG appearance \(RGB .*, alpha .*, \d+ changed pixels; exact RGBA required, minimum SSIM 0\.99\)\./,
  )
})
