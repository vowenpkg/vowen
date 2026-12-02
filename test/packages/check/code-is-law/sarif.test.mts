import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  formatGitHubAnnotations,
  reportToSarif,
  toSarifLog,
} from '../../../../packages/check/code-is-law/sarif.mts'
import type { CodeIsLawReport } from '../../../../packages/check/code-is-law/check-report-types.mts'

test('toSarifLog and formatGitHubAnnotations produce valid SARIF 2.1.0 and CI annotations', () => {
  const violations = [
    { file: 'a.yml', line: 12, rule: 'r2', message: 'Second rule\nline2' },
    { file: 'b.yml', rule: 'r1', message: 'First rule' },
    { file: 'c.yml', line: 3, rule: 'r1', message: 'Duplicate rule id' },
  ]
  const sarif = toSarifLog(violations)
  assert.equal(sarif.version, '2.1.0')
  assert.equal(sarif.runs[0]!.results.length, 3)
  assert.deepEqual(
    sarif.runs[0]!.tool.driver.rules.map(r => r.id),
    ['r1', 'r2'],
  )
  assert.equal(
    sarif.runs[0]!.results[0]!.locations[0]!.physicalLocation.region?.startLine,
    12,
  )
  assert.equal(
    sarif.runs[0]!.results[1]!.locations[0]!.physicalLocation.region,
    undefined,
  )

  const annotations = formatGitHubAnnotations(violations)
  assert.match(annotations, /::error file=a\.yml,line=12,title=r2::Second rule line2/)
  assert.match(annotations, /::error file=b\.yml,title=r1::First rule/)
})

test('reportToSarif converts CodeIsLawReport failures across catalog, outputs, dataPlacement, sections, and shellHook', () => {
  const report = {
    ok: false,
    catalog: {
      ok: false,
      scriptCount: 1,
      cliCount: 1,
      undocumentedClis: ['scripts/undoc.mts'],
      reason: 'Stale catalog',
    },
    outputs: {
      ok: false,
      checked: 1,
      failures: [
        { output: 'data/a.generated.json', generator: 'scripts/a.mts' },
        {
          output: 'data/b.generated.json',
          generator: 'scripts/b.mts',
          reason: 'mismatch',
        },
      ],
      unregistered: [],
    },
    dataPlacement: { ok: false, misplaced: ['.config/x.generated.json'] },
    workflows: { ok: false, checkedWorkflows: 1, violations: 2 },
    shellHook: { ok: false, checked: 2 },
  } as unknown as CodeIsLawReport

  const sarif = reportToSarif(report)
  const rules = sarif.runs[0]!.results.map(r => r.ruleId)
  assert.deepEqual(rules, [
    'code-is-law/stale-catalog',
    'code-is-law/undocumented-cli',
    'code-is-law/misplaced-generated-data',
    'code-is-law/stale-output',
    'code-is-law/stale-output',
    'code-is-law/workflows',
    'code-is-law/shell-hook-health',
  ])

  const clean = reportToSarif({
    ok: true,
    catalog: { ok: true, scriptCount: 0, cliCount: 0, undocumentedClis: [] },
    outputs: { ok: true, checked: 0, failures: [], unregistered: [] },
    dataPlacement: { ok: true, misplaced: [] },
    shellHook: { ok: true, checked: 2 },
  } as unknown as CodeIsLawReport)
  assert.equal(clean.runs[0]!.results.length, 0)
})
