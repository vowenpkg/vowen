import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  captionerMissingMessage,
  flagValueFrom,
  formatVisionFidelityReport,
  isReadableFile,
  main,
  measureVisionFidelity,
  parseExpectedStrings,
  rankVisionFidelityScores,
  scoreVisionFidelity,
  visionFidelityCandidates,
} from '../../../../../.vowen/scripts/ai/balancer/measure-vision-fidelity.mts'
import type {
  VisionFidelityReport,
  VisionFidelityScore,
} from '../../../../../.vowen/scripts/ai/balancer/measure-vision-fidelity.mts'
import { MODEL_CATALOG } from '../../../../../.vowen/scripts/ai/model/catalog.mts'
import { GAUGE_PROVIDERS } from '../../../../../.vowen/scripts/spend/offload.mts'

const scriptPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/ai/balancer/measure-vision-fidelity.mts',
    import.meta.url,
  ),
)

test('visionFidelityCandidates returns vision-capable catalog models', () => {
  const candidates = visionFidelityCandidates()
  assert.ok(candidates.length > 0)
  assert.ok(
    candidates.includes('fireworks-ai/accounts/fireworks/models/qwen3p7-plus'),
  )
  assert.ok(candidates.includes('synthetic/hf:Qwen/Qwen3.6-27B'))
  assert.ok(!candidates.includes('gpt-6-luna'))
})

test('parseExpectedStrings drops blank lines and preserves non-blank lines verbatim', () => {
  const text = '  glm-5p2 \n\n   \r\n22%\r\n\t\r\nGLM-5.2'
  assert.deepEqual(parseExpectedStrings(text), ['  glm-5p2 ', '22%', 'GLM-5.2'])
  assert.deepEqual(parseExpectedStrings('\n  \r\n\t\n'), [])
})

test('scoreVisionFidelity compares verbatim without case folding or trimming', () => {
  const exact = scoreVisionFidelity({
    candidateId: 'model-a',
    caption: 'Model glm-5p2 at 22% usage',
    expected: ['glm-5p2', '22%', 'gpt-5.6-terra'],
  })
  assert.deepEqual(exact, {
    candidateId: 'model-a',
    expectedCount: 3,
    hits: 2,
    missed: ['gpt-5.6-terra'],
  })

  // Case mismatch must miss rather than fold.
  const caseMiss = scoreVisionFidelity({
    candidateId: 'model-b',
    caption: 'GLM-5.2',
    expected: ['glm-5.2'],
  })
  assert.deepEqual(caseMiss, {
    candidateId: 'model-b',
    expectedCount: 1,
    hits: 0,
    missed: ['glm-5.2'],
  })

  // Empty caption scores zero and names every expectation as missed.
  const empty = scoreVisionFidelity({
    candidateId: 'model-c',
    caption: '',
    expected: ['alpha', 'beta'],
  })
  assert.deepEqual(empty, {
    candidateId: 'model-c',
    expectedCount: 2,
    hits: 0,
    missed: ['alpha', 'beta'],
  })
})

test('rankVisionFidelityScores orders highest hits first and breaks ties deterministically', () => {
  const input: VisionFidelityScore[] = [
    { candidateId: 'z-model', expectedCount: 3, hits: 2, missed: ['c'] },
    { candidateId: 'a-model', expectedCount: 3, hits: 2, missed: ['b'] },
    { candidateId: 'a-model', expectedCount: 3, hits: 2, missed: ['b'] },
    { candidateId: 'top-model', expectedCount: 3, hits: 3, missed: [] },
    {
      candidateId: 'low-model',
      expectedCount: 3,
      hits: 1,
      missed: ['a', 'b'],
    },
  ]

  const ranked = rankVisionFidelityScores(input)
  assert.deepEqual(
    ranked.map(score => `${score.candidateId}:${score.hits}`),
    ['top-model:3', 'a-model:2', 'a-model:2', 'z-model:2', 'low-model:1'],
  )
  // Does not mutate input array.
  assert.equal(input[0]!.candidateId, 'z-model')
})

test('measureVisionFidelity runs captioners sequentially, ranks scores, and propagates errors', async () => {
  const calls: string[] = []
  const captions = new Map<string, string>([
    ['cand-b', 'glm-5p2'],
    ['cand-a', 'glm-5p2 22%'],
  ])
  const report = await measureVisionFidelity({
    candidateIds: ['cand-b', 'cand-a'],
    caption: async ({ candidateId, imagePath }) => {
      assert.equal(imagePath, '/tmp/shot.png')
      calls.push(candidateId)
      return captions.get(candidateId) ?? ''
    },
    expected: ['glm-5p2', '22%'],
    imagePath: '/tmp/shot.png',
  })

  assert.deepEqual(calls, ['cand-b', 'cand-a'])
  assert.equal(report.expectedCount, 2)
  assert.equal(report.imagePath, '/tmp/shot.png')
  assert.deepEqual(
    report.scores.map(score => score.candidateId),
    ['cand-a', 'cand-b'],
  )
  assert.deepEqual(report.scores[0]!.missed, [])
  assert.deepEqual(report.scores[1]!.missed, ['22%'])

  await assert.rejects(
    measureVisionFidelity({
      candidateIds: ['cand-a'],
      caption: async () => {
        throw new Error('missing credentials')
      },
      expected: ['glm-5p2'],
      imagePath: '/tmp/shot.png',
    }),
    /missing credentials/,
  )
})

test('formatVisionFidelityReport formats exact hits and named misses', () => {
  const report: VisionFidelityReport = {
    expectedCount: 2,
    imagePath: '/tmp/shot.png',
    scores: [
      { candidateId: 'perfect-model', expectedCount: 2, hits: 2, missed: [] },
      {
        candidateId: 'blurry-model',
        expectedCount: 2,
        hits: 0,
        missed: ['glm-5p2', '22%'],
      },
    ],
  }
  const formatted = formatVisionFidelityReport(report)
  assert.equal(
    formatted,
    [
      'Vision fidelity: 2 expected strings, exact match only',
      '',
      '  perfect-model',
      '    2/2 exact',
      '  blurry-model',
      '    0/2 exact',
      '    MISREAD: glm-5p2 · 22%',
    ].join('\n'),
  )
})

test('flagValueFrom and isReadableFile validate CLI flags and regular files', t => {
  assert.equal(flagValueFrom(['--image', 'a.png'], '--expect'), undefined)
  assert.equal(flagValueFrom(['--image'], '--image'), undefined)
  assert.equal(flagValueFrom(['--image', '--json'], '--image'), undefined)
  assert.equal(flagValueFrom(['--image', 'a.png'], '--image'), 'a.png')

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-vision-file-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const filePath = path.join(tmp, 'shot.png')
  writeFileSync(filePath, 'png-placeholder')

  assert.equal(isReadableFile(filePath), true)
  assert.equal(isReadableFile(tmp), false)
  assert.equal(isReadableFile(path.join(tmp, 'missing.png')), false)

  assert.match(
    captionerMissingMessage(2),
    /with 2 vision candidates ready to score/,
  )
})

test('main validates argv, files, expectations, catalog candidates, and JSON/text output', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-vision-main-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const imagePath = path.join(tmp, 'shot.png')
  const emptyExpectPath = path.join(tmp, 'empty-expect.txt')
  const expectPath = path.join(tmp, 'expect.txt')
  writeFileSync(imagePath, 'fake-image')
  writeFileSync(emptyExpectPath, '\n   \n\t\n')
  writeFileSync(expectPath, 'glm-5p2\n22%\n')

  const savedArgv = process.argv
  const stdoutChunks: string[] = []
  const stderrChunks: string[] = []
  const stdoutMock = mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      stdoutChunks.push(String(chunk))
      return true
    },
  )
  const stderrMock = mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    },
  )
  t.after(() => {
    process.argv = savedArgv
    stdoutMock.mock.restore()
    stderrMock.mock.restore()
  })

  // 1. Missing both flags
  process.argv = ['node', 'measure-vision-fidelity.mts']
  assert.equal(main(), 1)
  assert.match(
    stderrChunks.join(''),
    /--image \(missing\), --expect \(missing\)/,
  )

  // 2. Missing --expect only (with valid --image)
  stderrChunks.length = 0
  process.argv = ['node', 'measure-vision-fidelity.mts', '--image', imagePath]
  assert.equal(main(), 1)
  assert.match(stderrChunks.join(''), /both --image and --expect are required/)

  // 3. Missing --image only (with valid --expect)
  stderrChunks.length = 0
  process.argv = ['node', 'measure-vision-fidelity.mts', '--expect', expectPath]
  assert.equal(main(), 1)
  assert.match(stderrChunks.join(''), /--image \(missing\)/)

  // 4. Unreadable --image
  stderrChunks.length = 0
  process.argv = [
    'node',
    'measure-vision-fidelity.mts',
    '--image',
    path.join(tmp, 'missing.png'),
    '--expect',
    expectPath,
  ]
  assert.equal(main(), 1)
  assert.match(stderrChunks.join(''), /the --image path is not a readable file/)

  // 5. Unreadable --expect
  stderrChunks.length = 0
  process.argv = [
    'node',
    'measure-vision-fidelity.mts',
    '--image',
    imagePath,
    '--expect',
    path.join(tmp, 'missing-expect.txt'),
  ]
  assert.equal(main(), 1)
  assert.match(
    stderrChunks.join(''),
    /the --expect path is not a readable file/,
  )

  // 6. Empty --expect file
  stderrChunks.length = 0
  process.argv = [
    'node',
    'measure-vision-fidelity.mts',
    '--image',
    imagePath,
    '--expect',
    emptyExpectPath,
  ]
  assert.equal(main(), 1)
  assert.match(
    stderrChunks.join(''),
    /the --expect file carries no expected strings/,
  )

  // 7. Text mode when captioner is not wired
  stderrChunks.length = 0
  stdoutChunks.length = 0
  process.argv = [
    'node',
    'measure-vision-fidelity.mts',
    '--image',
    imagePath,
    '--expect',
    expectPath,
  ]
  assert.equal(main(), 1)
  assert.equal(stdoutChunks.join(''), '')
  assert.match(
    stderrChunks.join(''),
    /no captioner is wired into this entry, so nothing was measured/,
  )

  // 8. JSON mode when captioner is not wired
  stderrChunks.length = 0
  stdoutChunks.length = 0
  process.argv = [
    'node',
    'measure-vision-fidelity.mts',
    '--image',
    imagePath,
    '--expect',
    expectPath,
    '--json',
  ]
  assert.equal(main(), 1)
  const payload = JSON.parse(stdoutChunks.join('')) as {
    candidates: string[]
    error: string
    expectedCount: number
    imagePath: string
    scores: unknown[]
  }
  assert.ok(payload.candidates.length > 0)
  assert.equal(payload.expectedCount, 2)
  assert.equal(payload.imagePath, imagePath)
  assert.deepEqual(payload.scores, [])
  assert.match(payload.error, /no captioner is wired into this entry/)

  // 9. Catalog with no vision candidates
  const savedModels = new Map(
    GAUGE_PROVIDERS.map(provider => [provider, MODEL_CATALOG[provider].models]),
  )
  t.after(() => {
    for (const [provider, models] of savedModels) {
      ;(MODEL_CATALOG[provider] as { models: unknown }).models = models
    }
  })
  for (const provider of GAUGE_PROVIDERS) {
    ;(MODEL_CATALOG[provider] as { models: unknown }).models = []
  }
  stderrChunks.length = 0
  process.argv = [
    'node',
    'measure-vision-fidelity.mts',
    '--image',
    imagePath,
    '--expect',
    expectPath,
  ]
  assert.equal(main(), 1)
  assert.match(
    stderrChunks.join(''),
    /no catalog model reads images, so fidelity cannot be measured/,
  )
})

test('CLI entrypoint responds to --describe and runs main on valid args', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-vision-cli-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const imagePath = path.join(tmp, 'shot.png')
  const expectPath = path.join(tmp, 'expect.txt')
  writeFileSync(imagePath, 'fake-image')
  writeFileSync(expectPath, 'glm-5p2\n')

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
  assert.equal(manifest.name, 'measure-vision-fidelity.mts')
  assert.match(manifest.description, /exact-character fidelity/)

  const runRes = spawnSync(
    process.execPath,
    [scriptPath, '--image', imagePath, '--expect', expectPath, '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(runRes.status, 1)
  const report = JSON.parse(runRes.stdout) as { expectedCount: number }
  assert.equal(report.expectedCount, 1)
})
