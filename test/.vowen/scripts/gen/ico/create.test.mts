import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { readIco } from '@simbo/ico'
import sharp from 'sharp'

import {
  assertIcoDimension,
  assertRegularFile,
  createIcoBuffer,
  createIcoFile,
  DEFAULT_ICO_SIZES,
  ensureResvgInitialized,
  inspectIcoFile,
  main,
  optimizePngFrameWithOxipng,
  parseIcoArgs,
  parseIcoSizes,
  renderRasterToPngFrame,
  renderSvgToPngFrame,
  resetIcoToolCaches,
  resolveOxipngBinary,
  SCRIPT_META,
  summarizeIcoFrames,
} from '../../../../../.vowen/scripts/gen/ico/create.mts'

const REPO_ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '../../../../..',
)
const SCRIPT_PATH = path.join(REPO_ROOT, '.vowen/scripts/gen/ico/create.mts')

const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ico-test-'))
after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

test('assertIcoDimension, ensureResvgInitialized, and assertRegularFile validate inputs', async () => {
  assert.doesNotThrow(() => assertIcoDimension(1))
  assert.doesNotThrow(() => assertIcoDimension(256))
  assert.throws(() => assertIcoDimension(0), /between 1 and 256/u)
  assert.throws(() => assertIcoDimension(257), /between 1 and 256/u)
  assert.throws(() => assertIcoDimension(1.5), /between 1 and 256/u)
  assert.throws(() => assertIcoDimension(Number.NaN), /between 1 and 256/u)

  await ensureResvgInitialized()
  await ensureResvgInitialized()

  const regularFile = path.join(tempDir, 'regular.txt')
  writeFileSync(regularFile, 'ok')
  const dirPath = path.join(tempDir, 'subdir')
  mkdirSync(dirPath, { recursive: true })
  const linkPath = path.join(tempDir, 'regular-link.txt')
  symlinkSync(regularFile, linkPath)

  assert.doesNotThrow(() => assertRegularFile(regularFile))
  assert.throws(
    () => assertRegularFile(path.join(tempDir, 'nope.txt')),
    /does not exist/u,
  )
  assert.throws(() => assertRegularFile(dirPath), /regular non-symlink/u)
  assert.throws(() => assertRegularFile(linkPath), /regular non-symlink/u)
})

test('resolveOxipngBinary and optimizePngFrameWithOxipng handle all tool and size branches', async () => {
  resetIcoToolCaches()
  assert.equal(
    await resolveOxipngBinary({
      ensureTool: async () => ({
        available: true,
        binPath: '/usr/local/bin/oxipng',
        version: '9.1.5',
      }),
    }),
    '/usr/local/bin/oxipng',
  )
  assert.equal(
    await resolveOxipngBinary({
      ensureTool: async () => ({ available: false }),
      commandExists: () => true,
    }),
    'oxipng',
  )
  assert.equal(
    await resolveOxipngBinary({
      ensureTool: async () => ({ available: false }),
      commandExists: () => false,
    }),
    undefined,
  )
  assert.equal(
    await resolveOxipngBinary({
      ensureTool: async () => {
        throw new Error('boom')
      },
    }),
    undefined,
  )

  const samplePng = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])
  assert.equal(
    await optimizePngFrameWithOxipng(samplePng, {
      resolveBinary: async () => undefined,
    }),
    samplePng,
  )
  assert.equal(
    await optimizePngFrameWithOxipng(samplePng, {
      resolveBinary: async () => 'oxipng',
      run: () =>
        ({ status: 1, stdout: '', stderr: 'fail' }) as ReturnType<
          typeof spawnSync
        >,
    }),
    samplePng,
  )

  const smaller = await optimizePngFrameWithOxipng(samplePng, {
    resolveBinary: async () => 'oxipng',
    run: (_cmd, args) => {
      const outIdx = args.indexOf('--out')
      writeFileSync(args[outIdx + 1]!, Buffer.from([1, 2]))
      return { status: 0, stdout: '', stderr: '' } as ReturnType<
        typeof spawnSync
      >
    },
  })
  assert.deepEqual(smaller, Buffer.from([1, 2]))

  const notSmaller = await optimizePngFrameWithOxipng(samplePng, {
    resolveBinary: async () => 'oxipng',
    run: (_cmd, args) => {
      const outIdx = args.indexOf('--out')
      writeFileSync(args[outIdx + 1]!, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9]))
      return { status: 0, stdout: '', stderr: '' } as ReturnType<
        typeof spawnSync
      >
    },
  })
  assert.equal(notSmaller, samplePng)
})

test('parseIcoSizes validates, deduplicates, and sorts dimensions', () => {
  assert.deepEqual(parseIcoSizes('48, 16, 32, 16'), [16, 32, 48])
  assert.deepEqual(parseIcoSizes('256'), [256])
  assert.throws(() => parseIcoSizes(''), /at least one/u)
  assert.throws(() => parseIcoSizes('0'), /between 1 and 256/u)
  assert.throws(() => parseIcoSizes('257'), /between 1 and 256/u)
  assert.throws(() => parseIcoSizes('16,abc'), /positive integer/u)
})

test('parseIcoArgs parses create, multi-source, --json, and inspect invocations', () => {
  const defaultCreate = parseIcoArgs(['logo.svg', '--json'])
  assert.equal(defaultCreate.mode, 'create')
  assert.deepEqual(defaultCreate.sources, ['logo.svg'])
  assert.deepEqual(defaultCreate.sizes, DEFAULT_ICO_SIZES)
  assert.equal(defaultCreate.optimize, true)
  assert.equal(
    defaultCreate.outPath,
    path.join(path.resolve('.'), 'favicon.ico'),
  )

  const customCreate = parseIcoArgs([
    'a.png',
    'b.png',
    '--out=dist/favicon.ico',
    '--sizes',
    '16,32',
    '--no-optimize',
  ])
  assert.equal(customCreate.mode, 'create')
  assert.deepEqual(customCreate.sources, ['a.png', 'b.png'])
  assert.equal(customCreate.outPath, 'dist/favicon.ico')
  assert.deepEqual(customCreate.sizes, [16, 32])
  assert.equal(customCreate.optimize, false)

  const inspectArgs = parseIcoArgs(['--inspect', 'favicon.ico'])
  assert.equal(inspectArgs.mode, 'inspect')
  assert.deepEqual(inspectArgs.sources, ['favicon.ico'])

  assert.throws(() => parseIcoArgs([]), /Usage:/u)
  assert.throws(() => parseIcoArgs(['--out']), /--out requires/u)
  assert.throws(() => parseIcoArgs(['--out=']), /--out= requires/u)
  assert.throws(() => parseIcoArgs(['--sizes']), /--sizes requires/u)
  assert.throws(() => parseIcoArgs(['--bogus', 'logo.svg']), /Unknown flag/u)
})

test('renderSvgToPngFrame, renderRasterToPngFrame, summarizeIcoFrames, and createIcoFile work end-to-end', async () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#111827"/><circle cx="32" cy="32" r="20" fill="#38bdf8"/></svg>'
  const svgPath = path.join(tempDir, 'square.svg')
  writeFileSync(svgPath, svg, 'utf8')

  const pngFrame = await renderSvgToPngFrame(svg, 24)
  const svgMeta = await sharp(pngFrame).metadata()
  assert.equal(svgMeta.width, 24)
  assert.equal(svgMeta.height, 24)

  const outPath = path.join(tempDir, 'out', 'favicon.ico')
  const result = await createIcoFile({
    sources: [svgPath],
    outPath,
    optimize: false,
  })
  assert.equal(result.outPath, outPath)
  assert.ok(result.bytes > 0)
  assert.deepEqual(
    result.frames.map(frame => [frame.width, frame.height, frame.format]),
    [
      [16, 16, 'png'],
      [32, 32, 'png'],
      [48, 48, 'png'],
    ],
  )

  const inspected = inspectIcoFile(outPath)
  assert.equal(inspected.length, 3)
  assert.deepEqual(summarizeIcoFrames(readFileSync(outPath)), inspected)

  const wideSvgPath = path.join(tempDir, 'wide.svg')
  writeFileSync(
    wideSvgPath,
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100" fill="#ef4444"/></svg>',
    'utf8',
  )
  const wideIco = await createIcoBuffer({
    sources: [wideSvgPath],
    sizes: [32],
    optimize: false,
  })
  assert.deepEqual(
    wideIco.frames.map(frame => [frame.width, frame.height]),
    [[32, 32]],
  )
})

test('createIcoBuffer supports single raster PNG and multi-PNG direct packing with optimizer hook', async () => {
  const rasterPath = path.join(tempDir, 'source-64.png')
  await sharp({
    create: {
      width: 64,
      height: 64,
      channels: 4,
      background: { r: 16, g: 185, b: 129, alpha: 1 },
    },
  })
    .png()
    .toFile(rasterPath)

  const directRaster = await renderRasterToPngFrame(rasterPath, 20)
  const rasterMeta = await sharp(directRaster).metadata()
  assert.equal(rasterMeta.width, 20)
  assert.equal(rasterMeta.height, 20)

  const singleResult = await createIcoBuffer({
    sources: [rasterPath],
    sizes: [16, 32],
    optimize: false,
  })
  assert.deepEqual(
    readIco(singleResult.ico).map(frame => [frame.width, frame.height]),
    [
      [16, 16],
      [32, 32],
    ],
  )

  const png16 = path.join(tempDir, 'icon-16.png')
  const png32 = path.join(tempDir, 'icon-32.png')
  await sharp(rasterPath).resize(16, 16).png().toFile(png16)
  await sharp(rasterPath).resize(32, 32).png().toFile(png32)

  let optimizerCalls = 0
  const multiResult = await createIcoBuffer({
    sources: [png16, png32],
    optimizePng: png => {
      optimizerCalls += 1
      return png
    },
  })
  assert.equal(optimizerCalls, 2)
  assert.deepEqual(
    readIco(multiResult.ico).map(frame => [frame.width, frame.height]),
    [
      [16, 16],
      [32, 32],
    ],
  )
})

test('createIcoBuffer rejects missing files, symlinks, and non-PNG multi-source inputs', async () => {
  const targetPath = path.join(tempDir, 'target.png')
  writeFileSync(targetPath, 'stub')
  const linkPath = path.join(tempDir, 'link.png')
  symlinkSync(targetPath, linkPath)

  await assert.rejects(
    () => createIcoBuffer({ sources: [] }),
    /at least one source/u,
  )
  await assert.rejects(
    () => createIcoBuffer({ sources: [path.join(tempDir, 'missing.png')] }),
    /does not exist/u,
  )
  await assert.rejects(
    () => createIcoBuffer({ sources: [linkPath] }),
    /regular non-symlink/u,
  )
  await assert.rejects(
    () =>
      createIcoBuffer({
        sources: [
          path.join(tempDir, 'square.svg'),
          path.join(tempDir, 'wide.svg'),
        ],
      }),
    /requires \.png files/u,
  )
})

test('main() and CLI entrypoint support --describe, --help, --json, create, inspect, and errors', async () => {
  assert.equal(SCRIPT_META.json, 'result')
  assert.ok(SCRIPT_META.describe.length > 0)

  const cliOut = path.join(tempDir, 'cli-favicon.ico')
  const createRes = await main(
    [
      path.join(tempDir, 'square.svg'),
      '--out',
      cliOut,
      '--sizes',
      '16,32',
      '--no-optimize',
    ],
    { json: true },
  )
  assert.equal(createRes.exitCode, 0)
  assert.ok(readFileSync(cliOut).byteLength > 0)

  const inspectRes = await main(['--inspect', cliOut], { json: true })
  assert.equal(inspectRes.exitCode, 0)

  const errorRes = await main(['--bogus'], { json: true })
  assert.equal(errorRes.exitCode, 1)
  assert.match(errorRes.error ?? '', /Unknown flag/u)

  const describeProc = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  )
  assert.equal(describeProc.status, 0, describeProc.stderr)
  const manifest = JSON.parse(describeProc.stdout) as {
    name: string
    description: string
  }
  assert.equal(manifest.name, 'create.mts')
  assert.equal(manifest.description, SCRIPT_META.describe)

  const helpProc = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  })
  assert.equal(helpProc.status, 0, helpProc.stderr)
  assert.match(helpProc.stdout, /--inspect/u)

  const jsonCliOut = path.join(tempDir, 'cli-json-favicon.ico')
  const jsonRunProc = spawnSync(
    process.execPath,
    [
      SCRIPT_PATH,
      path.join(tempDir, 'square.svg'),
      '--out',
      jsonCliOut,
      '--sizes',
      '16,32',
      '--no-optimize',
      '--json',
    ],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  )
  assert.equal(jsonRunProc.status, 0, jsonRunProc.stderr)
  const runPayload = JSON.parse(jsonRunProc.stdout) as {
    ok: boolean
    exitCode: number
    data: { outPath: string; frames: unknown[] }
  }
  assert.equal(runPayload.ok, true)
  assert.equal(runPayload.exitCode, 0)
  assert.equal(runPayload.data.frames.length, 2)
})
