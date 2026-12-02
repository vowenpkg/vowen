import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { readDistributedTestIgnores } from '../../../../.vowen/scripts/lint/distributed-test-ignores.mts'

function writeOxlintrc(repoRoot: string, rawContent: string): void {
  const configDir = path.join(repoRoot, '.config', 'vowen')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(path.join(configDir, 'oxlintrc.json'), rawContent)
}

test('readDistributedTestIgnores returns empty array for missing, invalid, or markerless configs', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dist-ignores-empty-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.deepEqual(readDistributedTestIgnores(dir), [])

  writeOxlintrc(dir, '{ invalid json')
  assert.deepEqual(readDistributedTestIgnores(dir), [])

  writeOxlintrc(dir, 'null')
  assert.deepEqual(readDistributedTestIgnores(dir), [])

  writeOxlintrc(dir, JSON.stringify({ ignorePatterns: 'not-an-array' }))
  assert.deepEqual(readDistributedTestIgnores(dir), [])

  writeOxlintrc(dir, JSON.stringify({ ignorePatterns: ['**/test/**'] }))
  assert.deepEqual(readDistributedTestIgnores(dir), [])

  writeOxlintrc(
    dir,
    JSON.stringify({ ignorePatterns: ['</vowen>', '<vowen>', '**/test/**'] }),
  )
  assert.deepEqual(readDistributedTestIgnores(dir), [])
})

test('readDistributedTestIgnores extracts only **/test/ string patterns inside <vowen> markers', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dist-ignores-valid-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeOxlintrc(
    dir,
    JSON.stringify({
      ignorePatterns: [
        '**/test/outside-before/**',
        '<vowen>',
        'dist/**',
        42,
        null,
        '**/test/unit/**',
        '**/test/integration/*.mts',
        '</vowen>',
        '**/test/outside-after/**',
      ],
    }),
  )

  assert.deepEqual(readDistributedTestIgnores(dir), [
    '**/test/unit/**',
    '**/test/integration/*.mts',
  ])
})
