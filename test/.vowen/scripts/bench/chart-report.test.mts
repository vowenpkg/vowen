import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { writeBenchmarkCharts } from '../../../../.vowen/scripts/bench/chart-report.mts'
import type { Measurement } from '../../../../.vowen/scripts/bench/charts.mts'

test('writeBenchmarkCharts renders grouped SVGs with known and fallback labels', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-chart-report-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const rows: Measurement[] = [
    {
      category: 'atomic',
      selector: '.flex',
      milliseconds: [0.1, 0.5],
      errors: [null, null],
    },
    {
      category: 'custom',
      selector: 'article > p',
      milliseconds: [0.3, 0.2],
      errors: [null, null],
    },
  ]

  await writeBenchmarkCharts(
    dir,
    {
      fixture: 'atomic',
      node: 'v26.0.0',
      jsdom: '26.1.0',
      rounds: 3,
      timestamp: '2026-11-28T12:00:00.000Z',
      candidateCommit: '1234567890abcdef',
      engines: [{ name: 'vowen 1.0.0' }, { name: 'nwsapi' }],
    },
    rows,
  )

  const files = readdirSync(dir).toSorted()
  assert.deepEqual(files, ['atomic-1.svg', 'custom-1.svg'])

  const atomicSvg = readFileSync(path.join(dir, 'atomic-1.svg'), 'utf8')
  assert.ok(atomicSvg.includes('Utility-class queries'))
  assert.ok(atomicSvg.includes('Utility-class fixture'))
  assert.ok(atomicSvg.includes('vowen v1.0.0'))
  assert.ok(atomicSvg.includes('2026-11-28 · 12345678'))

  const customSvg = readFileSync(path.join(dir, 'custom-1.svg'), 'utf8')
  assert.ok(customSvg.includes('custom-1'))
})

test('writeBenchmarkCharts falls back to generic fixture label and handles empty rows', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-chart-report-empty-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  await writeBenchmarkCharts(
    dir,
    {
      fixture: 'unknown-fixture',
      node: 'v26.0.0',
      jsdom: '26.1.0',
      rounds: 1,
      timestamp: '2026-11-28T12:00:00.000Z',
      candidateCommit: 'abcdef0123456789',
      engines: [{ name: 'vowen' }],
    },
    [],
  )
  assert.deepEqual(readdirSync(dir), [])

  await writeBenchmarkCharts(
    dir,
    {
      fixture: 'unknown-fixture',
      node: 'v26.0.0',
      jsdom: '26.1.0',
      rounds: 1,
      timestamp: '2026-11-28T12:00:00.000Z',
      candidateCommit: 'abcdef0123456789',
      engines: [{ name: 'vowen' }],
    },
    [
      {
        category: 'identifiers',
        selector: '#root',
        milliseconds: [0.04],
        errors: [null],
      },
    ],
  )
  const svg = readFileSync(path.join(dir, 'identifiers-1.svg'), 'utf8')
  assert.ok(svg.includes('Query fixture'))
  assert.ok(svg.includes('Basic selectors'))
})
