import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  compareImageAppearance,
  compareRgbaAppearance,
  compareSvgAppearance,
  imageSimilarityPasses,
  IMAGE_SIMILARITY_FLOOR,
  main,
  type RawImage,
} from '../../../../scripts/quality/image/compare.mts'

const image = (red: number, alpha = 255): RawImage => {
  return solidImage(64, 64, red, alpha)
}

const solidImage = (
  width: number,
  height: number,
  red: number,
  alpha = 255,
): RawImage => {
  const data = new Uint8Array(width * height * 4)
  for (let offset = 0; offset < data.length; offset += 4) {
    data[offset] = red
    data[offset + 3] = alpha
  }
  return { width, height, data }
}

const colorImage = (red: number, green: number, blue: number): RawImage => {
  const data = new Uint8Array(64 * 64 * 4)
  for (let offset = 0; offset < data.length; offset += 4) {
    data[offset] = red
    data[offset + 1] = green
    data[offset + 2] = blue
    data[offset + 3] = 255
  }
  return { width: 64, height: 64, data }
}

test('imageSimilarityPasses requires SSIM floors and zero changed pixels', () => {
  assert.equal(IMAGE_SIMILARITY_FLOOR, 0.99)
  assert.equal(
    imageSimilarityPasses({ rgb: 0.99, alpha: 1, pixelDiffs: 0 }),
    true,
  )
  assert.equal(
    imageSimilarityPasses({ rgb: 1, alpha: 0.9899, pixelDiffs: 0 }),
    false,
  )
  assert.equal(
    imageSimilarityPasses({ rgb: 1, alpha: 1, pixelDiffs: 1 }),
    false,
  )
})

test('compareRgbaAppearance scores RGB, alpha, and pixel deltas independently', async () => {
  const identical = await compareRgbaAppearance(image(100), image(100))
  assert.deepEqual(identical, { rgb: 1, alpha: 1, pixelDiffs: 0 })

  const colorChange = await compareRgbaAppearance(image(100), image(180))
  assert.ok(colorChange.rgb < 1)
  assert.equal(colorChange.alpha, 1)
  assert.ok(colorChange.pixelDiffs > 0)

  const alphaChange = await compareRgbaAppearance(
    image(100, 255),
    image(100, 100),
  )
  assert.equal(alphaChange.rgb, 1)
  assert.ok(alphaChange.alpha < 1)
})

test('compareRgbaAppearance catches a localized color change SSIM averages away', async () => {
  const original = solidImage(256, 256, 100)
  const changedData = original.data.slice()
  const offset = (128 * original.width + 128) * 4
  changedData[offset] = 255
  changedData[offset + 1] = 0
  changedData[offset + 2] = 0
  const comparison = await compareRgbaAppearance(original, {
    ...original,
    data: changedData,
  })
  assert.ok(comparison.rgb >= IMAGE_SIMILARITY_FLOOR)
  assert.ok(comparison.pixelDiffs > 0)
  assert.equal(imageSimilarityPasses(comparison), false)
})

test('compareRgbaAppearance catches color shifts with matching luminance', async () => {
  const red = colorImage(255, 0, 0)
  const green = colorImage(0, 130, 0)
  assert.equal(
    imageSimilarityPasses(await compareRgbaAppearance(red, green)),
    false,
  )
})

test('compareRgbaAppearance rejects differing dimensions and malformed buffers', async () => {
  await assert.rejects(
    () => compareRgbaAppearance(image(100), { ...image(100), width: 1 }),
    /dimensions differ/u,
  )
  await assert.rejects(
    () =>
      compareRgbaAppearance(
        { ...image(100), data: new Uint8Array(2) },
        image(100),
      ),
    /tightly packed RGBA/u,
  )
})

test('compareImageAppearance uses one shared decoder for both files', async () => {
  const inputs: string[] = []
  const result = await compareImageAppearance(
    'original.png',
    'compressed.png',
    async file => {
      inputs.push(file)
      return image(100)
    },
  )
  assert.deepEqual(inputs, ['original.png', 'compressed.png'])
  assert.deepEqual(result, { rgb: 1, alpha: 1, pixelDiffs: 0 })
})

test('compareSvgAppearance rasterizes before comparing appearance', async () => {
  const source =
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#e33"/></svg>'
  const sameAppearance = source.replace(
    ' fill="#e33"',
    ' fill="rgb(238, 51, 51)"',
  )
  assert.deepEqual(await compareSvgAppearance(source, sameAppearance), {
    rgb: 1,
    alpha: 1,
    pixelDiffs: 0,
    exactPixelDiffs: 0,
    exactRgbaEqual: true,
    framesCompared: 1,
  })
  const changed = source.replace('fill="#e33"', 'fill="#00f"')
  assert.equal(
    imageSimilarityPasses(await compareSvgAppearance(source, changed)),
    false,
  )
})

test('main reports usage and applies the visual-similarity floor', async () => {
  const output: string[] = []
  assert.equal(await main([], { log: message => output.push(message) }), 2)
  assert.match(output[0]!, /Usage:/u)

  const good: string[] = []
  assert.equal(
    await main(['original.png', 'small.png'], {
      compare: async () => ({ rgb: 0.992977, alpha: 0.998797, pixelDiffs: 0 }),
      log: message => good.push(message),
    }),
    0,
  )
  assert.match(good[0]!, /pass/u)

  assert.equal(
    await main(['original.png', 'bad.png'], {
      compare: async () => ({ rgb: 0.8, alpha: 1, pixelDiffs: 0 }),
      log: () => {},
    }),
    1,
  )

  const errors: string[] = []
  assert.equal(
    await main(['original.png', 'missing.png'], {
      compare: async () => {
        throw new Error('decode failed')
      },
      log: message => errors.push(message),
    }),
    1,
  )
  assert.equal(errors[0], 'decode failed')
  assert.equal(
    await main(['original.png', 'missing.png'], {
      compare: async () => {
        throw 'string failure'
      },
      log: message => errors.push(message),
    }),
    1,
  )
  assert.equal(errors[1], 'string failure')
})

test('compare-image-appearance CLI prints usage and handles missing files', () => {
  const script = fileURLToPath(
    new URL('../../../../scripts/quality/image/compare.mts', import.meta.url),
  )
  const usage = spawnSync(process.execPath, [script], { encoding: 'utf8' })
  assert.equal(usage.status, 2)
  assert.match(usage.stdout, /Usage:/u)

  const missing = spawnSync(
    process.execPath,
    [script, 'nonexistent-a.png', 'nonexistent-b.png'],
    { encoding: 'utf8' },
  )
  assert.equal(missing.status, 1)
})
