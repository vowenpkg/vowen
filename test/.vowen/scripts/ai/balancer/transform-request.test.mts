import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  formatTransformResult,
  main,
  parseTransformRequestArgs,
  readRequestBody,
  transformRequestFile,
} from '../../../../../.vowen/scripts/ai/balancer/transform-request.mts'

const scriptPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/ai/balancer/transform-request.mts',
    import.meta.url,
  ),
)

function makeImageBody(): unknown {
  return {
    messages: [
      {
        content: [
          {
            source: {
              data: Buffer.from('fake-png-bytes').toString('base64'),
              media_type: 'image/png',
              type: 'base64',
            },
            type: 'image',
          },
          { text: 'Read this terminal capture', type: 'text' },
        ],
        role: 'user',
      },
    ],
    model: 'claude-sonnet-4-6',
  }
}

test('parseTransformRequestArgs extracts --dry-run, --in, and --out values', () => {
  assert.deepEqual(parseTransformRequestArgs([]), {
    dryRun: false,
    inPath: undefined,
    outPath: undefined,
  })

  assert.deepEqual(
    parseTransformRequestArgs([
      '--in',
      'in.json',
      '--out',
      'out.json',
      '--dry-run',
    ]),
    {
      dryRun: true,
      inPath: 'in.json',
      outPath: 'out.json',
    },
  )

  assert.deepEqual(parseTransformRequestArgs(['--in', 'in.json', '--out']), {
    dryRun: false,
    inPath: 'in.json',
    outPath: undefined,
  })
})

test('readRequestBody reads valid JSON and reports unreadable or invalid JSON files', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-transform-read-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const missingPath = path.join(tmp, 'missing.json')
  assert.throws(
    () => readRequestBody(missingPath),
    /Cannot read the request body\./,
  )

  const badJsonPath = path.join(tmp, 'bad.json')
  writeFileSync(badJsonPath, '{not-json', 'utf8')
  assert.throws(
    () => readRequestBody(badJsonPath),
    /The request body is not valid JSON\./,
  )

  const validPath = path.join(tmp, 'valid.json')
  writeFileSync(validPath, '{"messages":[]}', 'utf8')
  assert.deepEqual(readRequestBody(validPath), { messages: [] })
})

test('transformRequestFile handles dry-run, missing --out, live image replacement, and no-image pass-through', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-transform-file-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const withImagePath = path.join(tmp, 'with-image.json')
  const noImagePath = path.join(tmp, 'no-image.json')
  const outPath = path.join(tmp, 'out.json')

  writeFileSync(withImagePath, JSON.stringify(makeImageBody()), 'utf8')
  writeFileSync(
    noImagePath,
    JSON.stringify({ messages: [{ content: 'hello', role: 'user' }] }),
    'utf8',
  )

  let assessCalls = 0
  const assess = async () => {
    assessCalls += 1
    return 'error TS2304: Cannot find name foo'
  }

  // Dry run counts images without calling assessor or requiring outPath.
  const dryResult = await transformRequestFile({
    assess,
    assessorModel: 'vision-model',
    dryRun: true,
    inPath: withImagePath,
    outPath: undefined,
  })
  assert.deepEqual(dryResult, {
    assessorModel: 'vision-model',
    images: 1,
    outPath: undefined,
    replaced: 0,
  })
  assert.equal(assessCalls, 0)

  // Live run without outPath throws.
  await assert.rejects(
    () =>
      transformRequestFile({
        assess,
        assessorModel: 'vision-model',
        dryRun: false,
        inPath: withImagePath,
        outPath: undefined,
      }),
    /No output path for the transformed body\./,
  )

  // Live run with image replaces it and writes formatted JSON.
  const liveResult = await transformRequestFile({
    assess,
    assessorModel: 'vision-model',
    dryRun: false,
    inPath: withImagePath,
    outPath,
  })
  assert.deepEqual(liveResult, {
    assessorModel: 'vision-model',
    images: 1,
    outPath,
    replaced: 1,
  })
  assert.equal(assessCalls, 1)

  const writtenText = readFileSync(outPath, 'utf8')
  assert.ok(writtenText.endsWith('\n'))
  const writtenBody = JSON.parse(writtenText) as {
    messages: Array<{ content: Array<{ text?: string; type: string }> }>
  }
  assert.equal(writtenBody.messages[0]!.content[0]!.type, 'text')
  assert.match(
    writtenBody.messages[0]!.content[0]!.text!,
    /error TS2304: Cannot find name foo/,
  )

  // Live run with zero images passes body through without calling assessor.
  const noImageOut = path.join(tmp, 'no-image-out.json')
  const passResult = await transformRequestFile({
    assess,
    assessorModel: 'vision-model',
    dryRun: false,
    inPath: noImagePath,
    outPath: noImageOut,
  })
  assert.deepEqual(passResult, {
    assessorModel: 'vision-model',
    images: 0,
    outPath: noImageOut,
    replaced: 0,
  })
  assert.equal(assessCalls, 1)
})

test('formatTransformResult formats singular, plural, dry-run, and live results', () => {
  assert.equal(
    formatTransformResult({
      dryRun: true,
      result: {
        assessorModel: 'm',
        images: 0,
        outPath: undefined,
        replaced: 0,
      },
    }),
    'No image in this body — a text-only backend already accepts it.',
  )

  assert.equal(
    formatTransformResult({
      dryRun: true,
      result: {
        assessorModel: 'm',
        images: 1,
        outPath: undefined,
        replaced: 0,
      },
    }),
    'Would replace 1 image with an assessment from m.',
  )

  assert.equal(
    formatTransformResult({
      dryRun: true,
      result: {
        assessorModel: 'm',
        images: 2,
        outPath: undefined,
        replaced: 0,
      },
    }),
    'Would replace 2 images with an assessment from m.',
  )

  assert.equal(
    formatTransformResult({
      dryRun: false,
      result: {
        assessorModel: 'm',
        images: 0,
        outPath: '/tmp/out.json',
        replaced: 0,
      },
    }),
    'No image in this body — written to /tmp/out.json unchanged.',
  )

  assert.equal(
    formatTransformResult({
      dryRun: false,
      result: {
        assessorModel: 'm',
        images: 1,
        outPath: '/tmp/out.json',
        replaced: 1,
      },
    }),
    [
      'Replaced 1 image with an assessment from m.',
      'Written to /tmp/out.json — it carries no image block, so a text-only backend accepts it.',
    ].join('\n'),
  )

  assert.equal(
    formatTransformResult({
      dryRun: false,
      result: {
        assessorModel: 'm',
        images: 3,
        outPath: '/tmp/out.json',
        replaced: 3,
      },
    }),
    [
      'Replaced 3 images with an assessment from m.',
      'Written to /tmp/out.json — it carries no image block, so a text-only backend accepts it.',
    ].join('\n'),
  )
})

test('main() handles missing --in, --dry-run, --json, and live no-image runs', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-transform-main-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const savedArgv = process.argv
  t.after(() => {
    process.argv = savedArgv
  })

  const stdoutChunks: string[] = []
  const stderrChunks: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdoutChunks.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrChunks.push(String(chunk))
    return true
  })

  // 1. Missing --in returns 1 and writes error to stderr.
  process.argv = ['node', 'transform-request.mts']
  assert.equal(await main(), 1)
  assert.match(stderrChunks.join(''), /No request body to transform\./)

  // 2. --dry-run human output.
  const inWithImage = path.join(tmp, 'req.json')
  writeFileSync(inWithImage, JSON.stringify(makeImageBody()), 'utf8')
  process.argv = [
    'node',
    'transform-request.mts',
    '--in',
    inWithImage,
    '--dry-run',
  ]
  assert.equal(await main(), 0)
  assert.match(
    stdoutChunks.join(''),
    /Would replace 1 image with an assessment/,
  )

  // 3. --dry-run --json output.
  stdoutChunks.length = 0
  process.argv = [
    'node',
    'transform-request.mts',
    '--in',
    inWithImage,
    '--dry-run',
    '--json',
  ]
  assert.equal(await main(), 0)
  const jsonResult = JSON.parse(stdoutChunks.join('')) as {
    images: number
    replaced: number
  }
  assert.equal(jsonResult.images, 1)
  assert.equal(jsonResult.replaced, 0)

  // 4. Live run with no images writes file and logs summary.
  stdoutChunks.length = 0
  const noImgIn = path.join(tmp, 'plain.json')
  const noImgOut = path.join(tmp, 'plain-out.json')
  writeFileSync(noImgIn, JSON.stringify({ messages: [] }), 'utf8')
  process.argv = [
    'node',
    'transform-request.mts',
    '--in',
    noImgIn,
    '--out',
    noImgOut,
  ]
  assert.equal(await main(), 0)
  assert.match(
    stdoutChunks.join(''),
    /No image in this body — written to .*plain-out\.json unchanged\./,
  )
})

test('CLI entrypoint executes --help, --describe, and live image replacement via registerHooks', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-transform-cli-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const helpRes = spawnSync(process.execPath, [scriptPath, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /--in <path>/)

  const describeRes = spawnSync(
    process.execPath,
    [scriptPath, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  const manifest = JSON.parse(describeRes.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'transform-request.mts')
  assert.match(manifest.description, /replaces every image/)

  // Live CLI run replacing an image with a mocked image-assessor module.
  const assessorMock = path.join(tmp, 'image-assessor-mock.mjs')
  const preload = path.join(tmp, 'preload.mjs')
  const inFile = path.join(tmp, 'in.json')
  const outFile = path.join(tmp, 'out.json')

  writeFileSync(
    assessorMock,
    `export function createBalancerImageAssessor() {
  return async () => 'mocked vision transcription'
}
`,
    'utf8',
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/transform-request.mts') &&
      specifier === './image/assessor.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(assessorMock).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    'utf8',
  )
  writeFileSync(inFile, JSON.stringify(makeImageBody()), 'utf8')

  const liveRes = spawnSync(
    process.execPath,
    [
      '--import',
      preload,
      scriptPath,
      '--in',
      inFile,
      '--out',
      outFile,
      '--json',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(liveRes.status, 0, liveRes.stderr)
  const liveJson = JSON.parse(liveRes.stdout) as {
    images: number
    outPath: string
    replaced: number
  }
  assert.equal(liveJson.images, 1)
  assert.equal(liveJson.replaced, 1)
  assert.equal(liveJson.outPath, outFile)

  const outBody = JSON.parse(readFileSync(outFile, 'utf8')) as {
    messages: Array<{ content: Array<{ text?: string; type: string }> }>
  }
  assert.equal(outBody.messages[0]!.content[0]!.type, 'text')
  assert.match(
    outBody.messages[0]!.content[0]!.text!,
    /mocked vision transcription/,
  )
})
