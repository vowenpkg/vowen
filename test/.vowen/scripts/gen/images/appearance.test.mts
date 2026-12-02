import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import sharp from 'sharp'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  compareImageAppearance,
  compareRgbaAppearance,
  compareSvgAppearance,
  decodeImage,
  IMAGE_SIMILARITY_FLOOR,
  imageSimilarityPasses,
  PIXEL_DIFFERENCE_THRESHOLD,
  renderSvgToRgba,
} from '../../../../../.vowen/scripts/gen/images/appearance.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-appearance-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function solidRgba(
  width: number,
  height: number,
  rgba: readonly [number, number, number, number],
): { data: Uint8Array; width: number; height: number } {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i += 1) {
    const offset = i * 4
    data[offset] = rgba[0]
    data[offset + 1] = rgba[1]
    data[offset + 2] = rgba[2]
    data[offset + 3] = rgba[3]
  }
  return { data, width, height }
}

test('pinned decoder compares PNG and JPEG pixels without FFmpeg', async t => {
  const directory = makeTempDir(t)
  const image = sharp({
    create: {
      width: 32,
      height: 32,
      channels: 4,
      background: { r: 35, g: 140, b: 220, alpha: 0.8 },
    },
  })
  const png = path.join(directory, 'fixture.png')
  const jpeg = path.join(directory, 'fixture.jpg')
  await image.clone().png().toFile(png)
  await image.clone().jpeg({ quality: 80 }).toFile(jpeg)
  for (const file of [png, jpeg]) {
    const decoded = await decodeImage(file)
    assert.deepEqual([decoded.width, decoded.height], [32, 32])
    assert.equal(
      imageSimilarityPasses(await compareImageAppearance(file, file)),
      true,
    )
  }
})

test('pinned WASM decoder compares JPEG XL pixels without a system decoder', async t => {
  const directory = makeTempDir(t)
  const file = path.join(directory, 'fixture.jxl')
  writeFileSync(
    file,
    Buffer.from('/wpBwEoIABAAZABLGIsVANSIMUbGGHkA0VHcB2CMjwgMk88f', 'base64'),
  )
  const decoded = await decodeImage(file)
  assert.deepEqual([decoded.width, decoded.height], [8, 8])
  assert.equal(
    imageSimilarityPasses(await compareImageAppearance(file, file)),
    true,
  )
})

test('SVG rendering, comparison, and file decoding work without external tools', async t => {
  const directory = makeTempDir(t)
  const blueSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#1e88e5"/></svg>'
  const redSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#e53935"/></svg>'

  const rendered = renderSvgToRgba(blueSvg)
  assert.deepEqual([rendered.width, rendered.height], [16, 16])
  assert.equal(rendered.data.length, 16 * 16 * 4)

  const same = await compareSvgAppearance(blueSvg, blueSvg)
  assert.equal(imageSimilarityPasses(same), true)

  const shifted = await compareSvgAppearance(blueSvg, redSvg)
  assert.equal(imageSimilarityPasses(shifted), false)
  assert.ok(shifted.pixelDiffs > 0)

  const svgFile = path.join(directory, 'fixture.SVG')
  writeFileSync(svgFile, blueSvg, 'utf8')
  const decoded = await decodeImage(svgFile)
  assert.deepEqual([decoded.width, decoded.height], [16, 16])
})

test('compareRgbaAppearance rejects mismatched dimensions and non-packed pixel buffers', async () => {
  const base = solidRgba(16, 16, [10, 20, 30, 255])

  await assert.rejects(
    () => compareRgbaAppearance(base, solidRgba(8, 16, [10, 20, 30, 255])),
    /Image dimensions differ: 16×16 and 8×16\./u,
  )
  await assert.rejects(
    () => compareRgbaAppearance(base, solidRgba(16, 8, [10, 20, 30, 255])),
    /Image dimensions differ: 16×16 and 16×8\./u,
  )
  await assert.rejects(
    () =>
      compareRgbaAppearance(
        { data: new Uint8Array(4), width: 16, height: 16 },
        base,
      ),
    /tightly packed RGBA pixels/u,
  )
  await assert.rejects(
    () =>
      compareRgbaAppearance(base, {
        data: new Uint8Array(4),
        width: 16,
        height: 16,
      }),
    /tightly packed RGBA pixels/u,
  )
})

test('imageSimilarityPasses checks rgb, alpha, pixelDiffs, and custom floor', async () => {
  assert.equal(IMAGE_SIMILARITY_FLOOR, 0.99)
  assert.equal(PIXEL_DIFFERENCE_THRESHOLD, 0.05)

  assert.equal(
    imageSimilarityPasses({ rgb: 0.99, alpha: 0.99, pixelDiffs: 0 }),
    true,
  )
  assert.equal(
    imageSimilarityPasses({ rgb: 0.98, alpha: 1, pixelDiffs: 0 }),
    false,
  )
  assert.equal(
    imageSimilarityPasses({ rgb: 1, alpha: 0.98, pixelDiffs: 0 }),
    false,
  )
  assert.equal(
    imageSimilarityPasses({ rgb: 1, alpha: 1, pixelDiffs: 1 }),
    false,
  )
  assert.equal(
    imageSimilarityPasses({ rgb: 0.95, alpha: 0.95, pixelDiffs: 0 }, 0.95),
    true,
  )

  const customLeft = solidRgba(16, 16, [40, 80, 120, 255])
  const customRight = solidRgba(16, 16, [40, 80, 120, 255])
  const similarity = await compareImageAppearance('left', 'right', async p =>
    p === 'left' ? customLeft : customRight,
  )
  assert.equal(imageSimilarityPasses(similarity), true)
})

test('compareRgbaAppearance propagates SSIM and BlazeDiff dimension-mismatch guards', t => {
  const dir = makeTempDir(t)
  const moduleUrl = pathToFileURL(
    fileURLToPath(
      new URL(
        '../../../../../.vowen/scripts/gen/images/appearance.mts',
        import.meta.url,
      ),
    ),
  ).href

  function runWithMock(
    target: 'ssim' | 'blazediff',
  ): ReturnType<typeof spawnSync> {
    const mockFile = path.join(dir, `${target}-mock.mjs`)
    const preloadFile = path.join(dir, `${target}-preload.mjs`)
    const specifier =
      target === 'ssim' ? '@blazediff/ssim/ssim' : '@blazediff/core-wasm'
    writeFileSync(
      mockFile,
      target === 'ssim'
        ? `export default function ssim() { return { kind: 'dimension-mismatch' } }\n`
        : `export async function initBlazediff() {}
export async function diff() { return { kind: 'dimension-mismatch' } }\n`,
    )
    writeFileSync(
      preloadFile,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(spec, ctx, nextResolve) {
    if (ctx.parentURL === ${JSON.stringify(moduleUrl)} && spec === ${JSON.stringify(specifier)}) {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(mockFile).href)} }
    }
    return nextResolve(spec, ctx)
  },
})
`,
    )
    return spawnSync(
      process.execPath,
      [
        '--import',
        preloadFile,
        '--input-type=module',
        '-e',
        `import { compareRgbaAppearance } from ${JSON.stringify(moduleUrl)};
const img = { data: new Uint8Array(16 * 16 * 4), width: 16, height: 16 };
await compareRgbaAppearance(img, img);`,
      ],
      { encoding: 'utf8' },
    )
  }

  const ssimRes = runWithMock('ssim')
  assert.notEqual(ssimRes.status, 0)
  assert.match(
    ssimRes.stderr,
    /SSIM could not compare images with different dimensions/u,
  )

  const diffRes = runWithMock('blazediff')
  assert.notEqual(diffRes.status, 0)
  assert.match(
    diffRes.stderr,
    /BlazeDiff could not compare images with different dimensions/u,
  )
})
