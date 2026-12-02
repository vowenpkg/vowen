import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runTask } from '../../../../packages/check/repo/commands.mts'
import {
  collectLockstepReportData,
  generateLockstepReport,
  resolveReportAssetPath,
  runLockstepReport,
} from '../../../../packages/check/repo/lockstep-report.mts'

function makeMultiRepo(
  files: Record<string, unknown>,
  reportConfig?: unknown,
): string {
  const root = mkdtempSync(join(tmpdir(), 'vowen-lockstep-report-'))
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: '@demo/widget' }, null, 2),
    'utf8',
  )
  mkdirSync(join(root, '.vowen/lockstep'), { recursive: true })
  for (const [name, data] of Object.entries(files)) {
    writeFileSync(
      join(root, '.vowen/lockstep', name),
      JSON.stringify(data, null, 2),
      'utf8',
    )
  }
  if (reportConfig !== undefined) {
    mkdirSync(join(root, '.config'), { recursive: true })
    writeFileSync(
      join(root, '.config/lockstep-report.json'),
      JSON.stringify(reportConfig, null, 2),
      'utf8',
    )
  }
  return root
}

test('generates interactive HTML report from .vowen/lockstep/*.json with OS-synced SVG theme toggle', () => {
  const root = makeMultiRepo(
    {
      'core.json': {
        area: 'core',
        rows: [
          {
            id: 'parse-fast',
            name: 'Fast Parse',
            description: 'Implemented in all ports.',
            category: 'core',
            ports: {
              rust: { status: 'implemented' },
              go: { status: 'implemented' },
            },
          },
          {
            id: 'extra-query',
            name: 'Extra Query',
            description: 'Planned parity feature.',
            category: 'feature',
            ports: {
              rust: { status: 'implemented' },
              go: { status: 'opt-out', reason: 'Planned for Stage 1' },
            },
          },
          {
            id: 'gpu-accel',
            name: 'GPU Accel',
            description: 'Hardware-specific opt-out.',
            category: 'feature',
            ports: {
              rust: { status: 'opt-out', reason: 'GPU optional' },
              go: { status: 'opt-out', reason: 'No GPU' },
            },
          },
          {
            id: 'bad-heuristic',
            name: 'Bad Heuristic',
            description: 'Measured regression.',
            category: 'rejected',
            ports: {
              rust: { status: 'opt-out', reason: 'Regressed 15%' },
              go: { status: 'opt-out', reason: 'Rejected' },
            },
          },
        ],
      },
    },
    {
      title: 'Widget Lock-Step Parity Report',
      verifiedChips: ['Suite 100% pass'],
      portStages: {
        'core:extra-query': { stage: 'Stage 1', group: 'Query Engine' },
      },
      skipRules: [{ idPrefix: 'gpu-', group: 'Hardware Specific' }],
    },
  )

  try {
    const data = collectLockstepReportData(root)
    assert.equal(data.repoName, 'widget')
    assert.equal(data.reportTitle, 'Widget Lock-Step Parity Report')
    assert.deepEqual(data.totals, {
      all: 4,
      keep: 1,
      port: 1,
      skip: 1,
      rejected: 1,
    })

    const { outPath } = generateLockstepReport(root)
    assert.equal(outPath, join(root, 'reports/lockstep.html'))
    const html = readFileSync(outPath, 'utf8')
    assert.match(html, /Widget Lock-Step Parity Report/)
    assert.match(html, /Suite 100% pass/)
    assert.match(html, /prefers-color-scheme: dark/)
    assert.match(html, /vowen-lockstep-theme/)
    assert.match(html, /<svg class="icon-sun"/)
    assert.match(html, /<svg class="icon-moon"/)
    assert.match(html, /Copy My Scope Decisions/)
    assert.match(html, /Stage 1 · Query Engine/)
    assert.match(html, /Hardware Specific/)
    assert.match(html, /1 Blocked Guardrails · 0 Present in Code/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('supports single-file .vowen/lockstep.json and routes via commands.mts report:lockstep', () => {
  const root = mkdtempSync(join(tmpdir(), 'vowen-lockstep-single-report-'))
  try {
    mkdirSync(join(root, '.vowen'), { recursive: true })
    writeFileSync(
      join(root, '.vowen/lockstep.json'),
      JSON.stringify({
        area: 'single',
        rows: [
          {
            id: 'alpha',
            name: 'Alpha',
            description: 'Done everywhere.',
            category: 'core',
            ports: {
              rust: { status: 'implemented' },
              ts: { status: 'implemented' },
            },
          },
        ],
      }),
      'utf8',
    )

    const exitCode = runTask(
      'report:lockstep',
      ['--out', 'docs/custom-report.html'],
      root,
      {
        tasks: {},
        testPatterns: [],
        fuzzPatterns: [],
      },
    )
    assert.equal(exitCode, 0)
    const html = readFileSync(join(root, 'docs/custom-report.html'), 'utf8')
    assert.match(html, /100\.0% active parity/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('rejects unknown report:lockstep flags', () => {
  assert.throws(
    () => runLockstepReport(process.cwd(), ['--bogus']),
    /Unknown report:lockstep option: --bogus/,
  )
})

test('resolves report-local assets under reports/assets/ and blocks path traversal', () => {
  const root = mkdtempSync(join(tmpdir(), 'vowen-report-assets-'))
  try {
    const reportDir = join(root, 'reports')
    mkdirSync(join(reportDir, 'assets/sub'), { recursive: true })
    writeFileSync(join(reportDir, 'assets/sub/icon.svg'), '<svg/>', 'utf8')
    writeFileSync(join(root, 'secret.txt'), 'nope', 'utf8')

    const found = resolveReportAssetPath(reportDir, '/assets/sub/icon.svg?v=1')
    assert.deepEqual(found, {
      filePath: join(reportDir, 'assets/sub/icon.svg'),
      contentType: 'image/svg+xml; charset=utf-8',
    })
    assert.equal(
      resolveReportAssetPath(reportDir, '/assets/../../secret.txt'),
      null,
    )
    assert.equal(resolveReportAssetPath(reportDir, '/assets/missing.png'), null)
    assert.equal(resolveReportAssetPath(reportDir, '/other/icon.svg'), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
