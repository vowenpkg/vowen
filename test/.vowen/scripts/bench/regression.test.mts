import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  DEFAULT_BASELINE_PATH,
  DEFAULT_MAX_REGRESSION_PCT,
  comparePerfMetrics,
  extractMeasuredMetrics,
  formatComparisonTable,
  formatDeltaPct,
  loadPerfBaselines,
  parseMetricOverride,
  parseRegressionArgs,
  runPerfRegressionCheck,
  runPerfRegressionCli,
} from '../../../../.vowen/scripts/bench/regression.mts'

const REGRESSION_SCRIPT = fileURLToPath(
  new URL('../../../../.vowen/scripts/bench/regression.mts', import.meta.url),
)

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-bench-regression-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function captureCli(
  argv: readonly string[],
  rootDir: string,
): { exitCode: number; stdout: string; stderr: string } {
  const stdoutChunks: string[] = []
  const stderrChunks: string[] = []
  const originalStdoutWrite = process.stdout.write.bind(process.stdout)
  const originalStderrWrite = process.stderr.write.bind(process.stderr)
  process.stdout.write = ((chunk: string | Uint8Array): boolean => {
    stdoutChunks.push(String(chunk))
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    stderrChunks.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  try {
    const exitCode = runPerfRegressionCli(argv, rootDir)
    return {
      exitCode,
      stdout: stdoutChunks.join(''),
      stderr: stderrChunks.join(''),
    }
  } finally {
    process.stdout.write = originalStdoutWrite
    process.stderr.write = originalStderrWrite
  }
}

test('parseMetricOverride and parseRegressionArgs parse valid and invalid flags', () => {
  assert.deepEqual(parseMetricOverride('parse.small=12.5'), [
    'parse.small',
    12.5,
  ])
  assert.throws(() => parseMetricOverride('missing-equals'), /Invalid metric/)
  assert.throws(() => parseMetricOverride('=12'), /Invalid metric/)
  assert.throws(() => parseMetricOverride('key='), /Invalid metric/)
  assert.throws(() => parseMetricOverride('key=-1'), /Invalid metric value/)

  const parsed = parseRegressionArgs([
    '--baseline',
    'custom/base.json',
    '--input=measured.json',
    '--metric',
    'a=10',
    '--metric=b=20.5',
    '--max-regression-pct=2.5',
    '--update',
    '--force',
    '--allow-empty',
    '--json',
  ])
  assert.equal(parsed.baseline, 'custom/base.json')
  assert.equal(parsed.input, 'measured.json')
  assert.deepEqual(parsed.metrics, { a: 10, b: 20.5 })
  assert.equal(parsed.maxRegressionPct, 2.5)
  assert.equal(parsed.update, true)
  assert.equal(parsed.force, true)
  assert.equal(parsed.allowEmpty, true)
  assert.equal(parsed.json, true)

  const spaced = parseRegressionArgs([
    '--baseline=b.json',
    '--input',
    'm.json',
    '--max-regression-pct',
    '4',
  ])
  assert.equal(spaced.baseline, 'b.json')
  assert.equal(spaced.input, 'm.json')
  assert.equal(spaced.maxRegressionPct, 4)

  assert.throws(
    () => parseRegressionArgs(['--baseline=']),
    /Missing flag value/,
  )
  assert.throws(() => parseRegressionArgs(['--input']), /Missing flag value/)
  assert.throws(
    () => parseRegressionArgs(['--input', '--json']),
    /Missing flag value/,
  )
  assert.throws(() => parseRegressionArgs(['--unknown']), /Unknown CLI option/)
})

test('loadPerfBaselines and extractMeasuredMetrics handle supported shapes and errors', t => {
  const dir = makeTempDir(t)
  assert.throws(
    () => loadPerfBaselines(path.join(dir, 'missing.json')),
    /Baseline file not found/,
  )

  const invalidPath = path.join(dir, 'invalid.json')
  writeFileSync(invalidPath, JSON.stringify({ nope: true }), 'utf8')
  assert.throws(() => loadPerfBaselines(invalidPath), /Invalid baseline file/)

  const minimalPath = path.join(dir, 'minimal.json')
  writeFileSync(minimalPath, JSON.stringify({ metrics: { fast: 10 } }), 'utf8')
  const minimal = loadPerfBaselines(minimalPath)
  assert.equal(minimal.schemaVersion, 1)
  assert.equal(minimal.maxRegressionPct, DEFAULT_MAX_REGRESSION_PCT)
  assert.equal(minimal.unit, 'ms')
  assert.deepEqual(minimal.metrics, { fast: 10 })

  const explicitPath = path.join(dir, 'explicit.json')
  writeFileSync(
    explicitPath,
    JSON.stringify({
      schemaVersion: 2,
      maxRegressionPct: 2,
      unit: 'us',
      metrics: { fast: 15 },
    }),
    'utf8',
  )
  const explicit = loadPerfBaselines(explicitPath)
  assert.equal(explicit.schemaVersion, 2)
  assert.equal(explicit.maxRegressionPct, 2)
  assert.equal(explicit.unit, 'us')

  assert.deepEqual(
    extractMeasuredMetrics({ metrics: { a: 1, b: { medianMs: 2 } } }),
    {
      a: 1,
      b: 2,
    },
  )
  assert.deepEqual(
    extractMeasuredMetrics({ results: { a: { median: 3.5 }, b: 4 } }),
    { a: 3.5, b: 4 },
  )
  assert.deepEqual(extractMeasuredMetrics({ direct: 9 }), { direct: 9 })

  assert.throws(() => extractMeasuredMetrics(null), /Invalid measured input/)
  assert.throws(() => extractMeasuredMetrics([1, 2]), /Invalid measured input/)
  assert.throws(
    () => extractMeasuredMetrics({ metrics: [] }),
    /Invalid measured metrics field/,
  )
})

test('comparePerfMetrics classifies improvements, <=3% within-budget, and >3% investigate', () => {
  const report = comparePerfMetrics(
    {
      improved: 100,
      exactThree: 100,
      slower: 100,
      zeroSame: 0,
      zeroRegressed: 0,
    },
    {
      improved: 95,
      exactThree: 103,
      slower: 103.1,
      zeroSame: 0,
      zeroRegressed: 1,
      untracked: 999,
    },
  )

  assert.equal(report.passed, false)
  assert.equal(report.checked.length, 5)
  assert.deepEqual(
    report.improvements.map(entry => entry.metric),
    ['improved'],
  )
  assert.deepEqual(
    report.withinBudget.map(entry => entry.metric),
    ['exactThree', 'zeroSame'],
  )
  assert.deepEqual(
    report.investigate.map(entry => entry.metric),
    ['slower', 'zeroRegressed'],
  )

  assert.equal(formatDeltaPct(-5), '-5.00%')
  assert.equal(formatDeltaPct(3.1), '+3.10%')
  assert.equal(formatDeltaPct(0), '0.00%')
  assert.equal(formatDeltaPct(Number.POSITIVE_INFINITY), '+Inf%')
  const table = formatComparisonTable(report.checked)
  assert.match(table, /Baseline \(ms\)/)
  assert.match(table, /exactThree/)
})

test('runPerfRegressionCheck and CLI support investigate guidance, --update, --force, --allow-empty, and --json', t => {
  const dir = makeTempDir(t)
  const baselineRel = DEFAULT_BASELINE_PATH
  const baselineAbs = path.join(dir, baselineRel)
  writeFileSync(
    path.join(dir, 'measured-ok.json'),
    JSON.stringify({ metrics: { parse: 98, lex: 102 } }),
    'utf8',
  )
  writeFileSync(
    path.join(dir, 'measured-slow.json'),
    JSON.stringify({ metrics: { parse: 106 } }),
    'utf8',
  )
  const baseObj = {
    schemaVersion: 1,
    maxRegressionPct: 3,
    unit: 'ms',
    metrics: { parse: 100, lex: 100 },
  }
  const baseDir = path.dirname(baselineAbs)
  execFileSync('mkdir', ['-p', baseDir])
  writeFileSync(baselineAbs, `${JSON.stringify(baseObj, null, 2)}\n`, 'utf8')

  assert.throws(
    () =>
      runPerfRegressionCheck(
        parseRegressionArgs(['--input', 'missing-input.json']),
        dir,
      ),
    /Input file not found/,
  )

  const ok = captureCli(['--input', 'measured-ok.json', '--update'], dir)
  assert.equal(ok.exitCode, 0)
  assert.match(ok.stdout, /OK: 2 metric\(s\) within <= 3%/)
  assert.match(ok.stdout, /Updated baselines/)
  const afterOk = JSON.parse(readFileSync(baselineAbs, 'utf8')) as {
    metrics: Record<string, number>
  }
  assert.equal(afterOk.metrics['parse'], 98)
  assert.equal(afterOk.metrics['lex'], 102)

  const slow = captureCli(['--input', 'measured-slow.json'], dir)
  assert.equal(slow.exitCode, 1)
  assert.match(
    slow.stderr,
    /INVESTIGATE: 1 metric\(s\) regressed by more than 3%/,
  )
  assert.match(slow.stderr, /salvage and improve/)

  const slowJson = captureCli(['--input', 'measured-slow.json', '--json'], dir)
  assert.equal(slowJson.exitCode, 1)
  const parsedJson = JSON.parse(slowJson.stdout) as {
    passed: boolean
    investigate: Array<{ metric: string }>
  }
  assert.equal(parsedJson.passed, false)
  assert.equal(parsedJson.investigate[0]?.metric, 'parse')

  const forced = captureCli(
    ['--input', 'measured-slow.json', '--update', '--force'],
    dir,
  )
  assert.equal(forced.exitCode, 0)
  assert.match(forced.stderr, /INVESTIGATE: 1 metric\(s\)/)
  assert.match(forced.stdout, /Updated baselines .* \(--force\)/)

  const emptyFail = captureCli([], dir)
  assert.equal(emptyFail.exitCode, 1)
  assert.match(
    emptyFail.stderr,
    /no tracked benchmark metrics matched baseline/,
  )

  const emptyAllow = captureCli(['--allow-empty'], dir)
  assert.equal(emptyAllow.exitCode, 0)
  assert.match(emptyAllow.stdout, /0 benchmark metrics checked/)
})

test('regression CLI responds to --describe and --help without side effects', () => {
  const described = execFileSync(
    process.execPath,
    [REGRESSION_SCRIPT, '--describe'],
    { encoding: 'utf8' },
  )
  assert.match(described, /3%/)

  const help = execFileSync(process.execPath, [REGRESSION_SCRIPT, '--help'], {
    encoding: 'utf8',
  })
  assert.match(help, /--max-regression-pct/)
})
