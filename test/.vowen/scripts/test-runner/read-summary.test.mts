import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { readTestSummaryCounts } from '../../../../.vowen/scripts/test-runner/read-summary.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-read-summary-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('readTestSummaryCounts returns undefined when summary file is missing', t => {
  const dir = makeTempDir(t)
  assert.equal(readTestSummaryCounts(path.join(dir, 'missing.json')), undefined)
})

test('readTestSummaryCounts returns parsed counts for valid summary JSON', t => {
  const dir = makeTempDir(t)
  const filePath = path.join(dir, 'summary.json')
  writeFileSync(filePath, JSON.stringify({ failed: 1, passed: 9, total: 10 }))

  assert.deepEqual(readTestSummaryCounts(filePath), {
    failed: 1,
    passed: 9,
    total: 10,
  })
})

test('readTestSummaryCounts returns undefined on malformed JSON', t => {
  const dir = makeTempDir(t)
  const filePath = path.join(dir, 'bad.json')
  writeFileSync(filePath, '{not valid json')

  assert.equal(readTestSummaryCounts(filePath), undefined)
})

test('readTestSummaryCounts returns undefined when any required field is not a number', t => {
  const dir = makeTempDir(t)

  const cases = [
    { failed: '0', passed: 2, total: 2 },
    { failed: 0, passed: '2', total: 2 },
    { failed: 0, passed: 2, total: null },
    { failed: 0, passed: 2 },
    [],
  ]

  for (let i = 0; i < cases.length; i += 1) {
    const filePath = path.join(dir, `shape-${i}.json`)
    writeFileSync(filePath, JSON.stringify(cases[i]))
    assert.equal(readTestSummaryCounts(filePath), undefined)
  }
})
