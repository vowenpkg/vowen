import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import provider, {
  COVERAGE_CONTEXT_PARAMETER,
  separateCoverageContexts,
} from '../../../../scripts/cover/bootstrap/context-provider.mts'

test('coverage context separation labels only extended file URLs', () => {
  const input = {
    result: [
      { url: 'file:///src/a.mjs', isExtendedContext: true },
      { url: 'file:///src/b.mjs', isExtendedContext: false },
    ],
  }
  assert.equal(separateCoverageContexts(input), input)
  assert.equal(
    new URL(input.result[0].url).searchParams.get(COVERAGE_CONTEXT_PARAMETER),
    'node',
  )
  assert.equal(input.result[1].url, 'file:///src/b.mjs')
  assert.throws(() => separateCoverageContexts({}), /result array/)
  assert.throws(
    () =>
      separateCoverageContexts({
        result: [{ url: 'https://example.com/a.js', isExtendedContext: true }],
      }),
    /Unsupported coverage context URL/,
  )
  assert.throws(
    () =>
      separateCoverageContexts({
        result: [
          {
            url: `file:///src/a.mjs?${COVERAGE_CONTEXT_PARAMETER}=node`,
            isExtendedContext: true,
          },
        ],
      }),
    /Unsupported coverage context URL/,
  )
})

test('coverage provider wraps upstream methods, records timing, and rewrites V8 contexts', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-v8-provider-'))
  t.after(() => {
    delete process.env.VOWEN_COVERAGE_TIMING_FILE
    delete process.env.VOWEN_VITEST_DIR
    delete process.env.VOWEN_MOCK_TAKE_COVERAGE
    rmSync(root, { recursive: true, force: true })
  })
  const upstream = path.join(root, 'node_modules/@vitest/coverage-v8/dist')
  mkdirSync(upstream, { recursive: true })
  writeFileSync(
    path.join(root, 'node_modules/@vitest/coverage-v8/package.json'),
    '{"type":"module"}\n',
  )
  writeFileSync(
    path.join(upstream, 'index.js'),
    `export default {
      async getProvider(){ return {name:'v8', async generateCoverage(){return 1}, async generateReports(){return 2} } },
      async startCoverage(){return 'started'}, async stopCoverage(){return 'stopped'},
      async takeCoverage(){return process.env.VOWEN_MOCK_TAKE_COVERAGE === 'object' ? {} : process.env.VOWEN_MOCK_TAKE_COVERAGE}
    }\n`,
  )
  process.env.VOWEN_VITEST_DIR = path.join(root, 'node_modules/vitest')
  const timing = path.join(root, 'timing.json')
  process.env.VOWEN_COVERAGE_TIMING_FILE = timing
  const value = await provider.getProvider('context')
  assert.equal(value.name, 'custom')
  assert.equal(await value.generateCoverage(), 1)
  assert.equal(await value.generateReports(), 2)
  const times = JSON.parse(readFileSync(timing, 'utf8'))
  assert.equal(typeof times.generateCoverageMs, 'number')
  assert.equal(typeof times.generateReportsMs, 'number')
  assert.equal(await provider.startCoverage(), 'started')
  assert.equal(await provider.stopCoverage(), 'stopped')

  const report = path.join(root, 'raw-coverage.json')
  writeFileSync(
    report,
    JSON.stringify({
      result: [
        {
          url: pathToFileURL(path.join(root, 'source.mjs')).href,
          isExtendedContext: true,
        },
      ],
    }),
  )
  process.env.VOWEN_MOCK_TAKE_COVERAGE = report
  assert.equal(await provider.takeCoverage(), report)
  assert.equal(
    JSON.parse(readFileSync(report, 'utf8')).result[0].url.includes(
      COVERAGE_CONTEXT_PARAMETER,
    ),
    true,
  )
  delete process.env.VOWEN_MOCK_TAKE_COVERAGE
  assert.equal(await provider.takeCoverage(), undefined)
  process.env.VOWEN_MOCK_TAKE_COVERAGE = 'object'
  await assert.rejects(provider.takeCoverage(), /coverage filename/)

  delete process.env.VOWEN_COVERAGE_TIMING_FILE
  const withoutTiming = await provider.getProvider('without-timing')
  assert.equal(withoutTiming.name, 'custom')
  assert.equal(await withoutTiming.generateCoverage(), 1)
})

test('coverage provider requires the existing Vitest installation before loading upstream', () => {
  const providerUrl = pathToFileURL(
    fileURLToPath(
      new URL(
        '../../../../scripts/cover/bootstrap/context-provider.mts',
        import.meta.url,
      ),
    ),
  ).href
  const env = { ...process.env }
  delete env.VOWEN_VITEST_DIR
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict'; const { default: p } = await import(${JSON.stringify(providerUrl)}); await assert.rejects(p.getProvider(), /Set VOWEN_VITEST_DIR to the existing Vitest installation/);`,
    ],
    { env, encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr)
})
