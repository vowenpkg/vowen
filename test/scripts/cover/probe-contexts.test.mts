import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

test('coverage context probe records separate parent and child selector hits', t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-context-probe-'))
  const evidence = path.join(directory, 'probe.json')
  const script = fileURLToPath(
    new URL('../../../scripts/cover/probe-contexts.mts', import.meta.url),
  )
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const result = spawnSync(process.execPath, [script, evidence], {
    cwd: path.resolve('.'),
    encoding: 'utf8',
    timeout: 60_000,
    env: process.env,
  })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const report = JSON.parse(readFileSync(evidence, 'utf8'))
  assert.equal(report.nestedVitestLaunches, 1)
  assert.deepEqual(
    report.cases.map(
      (item: { selectors: Record<string, number[]> }) =>
        item.selectors.MapPrototypeGetOrInsert,
    ),
    [[1, 1]],
  )
  assert.deepEqual(
    report.cases.map(
      (item: { selectors: Record<string, number[]> }) =>
        item.selectors.MapPrototypeGetOrInsertComputed,
    ),
    [[1, 1]],
  )
})

test('coverage context probe reports a missing Vitest installation', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const script = fileURLToPath(
    new URL('../../../scripts/cover/probe-contexts.mts', import.meta.url),
  )
  const result = spawnSync(process.execPath, [script], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, VOWEN_VITEST_DIR: '' },
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Set VOWEN_VITEST_DIR/)
})
