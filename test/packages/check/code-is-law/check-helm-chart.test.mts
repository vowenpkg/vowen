import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkHelmChartText,
  checkHelmCharts,
  runCheckHelmChartsCli,
} from '../../../../packages/check/code-is-law/check-helm-chart.mts'

test('checkHelmChartText validates apiVersion v2, name, semver version, and HTTPS repos', () => {
  const clean = [
    '# chart',
    'apiVersion: v2',
    'name: vowen-app',
    'version: 1.2.3',
    'dependencies:',
    '  - name: redis',
    '    repository: https://charts.example.com',
  ].join('\n')
  assert.deepEqual(checkHelmChartText('Chart.yaml', clean), [])

  const bad = ['apiVersion: v1', 'repository: http://charts.example.com'].join(
    '\n',
  )
  assert.deepEqual(
    checkHelmChartText('Chart.yaml', bad).map(v => v.rule),
    [
      'helm-plaintext-repo',
      'helm-invalid-api-version',
      'helm-missing-name',
      'helm-invalid-version',
    ],
  )
})

test('checkHelmCharts scans root and charts/ and passes live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-helm-'))
  try {
    assert.equal(runCheckHelmChartsCli([], root), 0)

    mkdirSync(path.join(root, 'charts/api'), { recursive: true })
    writeFileSync(
      path.join(root, 'Chart.yaml'),
      'apiVersion: v2\nname: root\nversion: 1.0.0\n',
    )
    writeFileSync(
      path.join(root, 'charts/api/Chart.yaml'),
      'apiVersion: v2\nname: api\nversion: 0.1.0\n',
    )
    assert.equal(checkHelmCharts(root).checkedCharts, 2)
    assert.equal(runCheckHelmChartsCli([], root), 0)
    assert.equal(runCheckHelmChartsCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'Chart.yaml'), 'apiVersion: v1\n')
    assert.equal(runCheckHelmChartsCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-helm-chart.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkHelmCharts().ok, true)
})
