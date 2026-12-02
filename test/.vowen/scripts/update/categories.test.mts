import assert from 'node:assert/strict'
import test from 'node:test'

import { SOAK_DAYS } from '../../../../.vowen/scripts/constants/soak.mts'
import {
  UPDATE_CATEGORIES,
  findUpdateCategoryPolicyViolations,
  formatUpdateCategoryHelp,
  getUpdateSoakDays,
} from '../../../../.vowen/scripts/update/categories.mts'
import type { UpdateCategory } from '../../../../.vowen/scripts/update/categories.mts'

test('UPDATE_CATEGORIES defines expected category ids and valid shipped policy', () => {
  assert.deepEqual(
    UPDATE_CATEGORIES.map(category => category.id),
    [
      'package-managers',
      'security-analysis',
      'javascript-build',
      'mcp-tooling',
      'runtime-toolchains',
      'other-ecosystems',
    ],
  )
  assert.deepEqual(findUpdateCategoryPolicyViolations(), [])
})

test('getUpdateSoakDays resolves category soak windows case-insensitively and falls back to default', () => {
  assert.equal(getUpdateSoakDays('npm'), 1)
  assert.equal(getUpdateSoakDays('NPM'), 1)
  assert.equal(getUpdateSoakDays('Agentshield'), 1)
  assert.equal(getUpdateSoakDays('oxlint'), 1)
  assert.equal(getUpdateSoakDays('chrome-devtools-mcp'), 1)

  assert.equal(getUpdateSoakDays('mise'), SOAK_DAYS)
  assert.equal(getUpdateSoakDays('Node'), SOAK_DAYS)
  assert.equal(getUpdateSoakDays('Cargo'), SOAK_DAYS)
  assert.equal(getUpdateSoakDays('npm dependencies'), SOAK_DAYS)

  assert.equal(getUpdateSoakDays('unknown-package'), SOAK_DAYS)
  assert.equal(getUpdateSoakDays('unknown-package', 14), 14)
  assert.equal(getUpdateSoakDays('unknown-package', 0), 0)
})

test('findUpdateCategoryPolicyViolations reports invalid soak windows and duplicate targets', () => {
  const mutableCategories = UPDATE_CATEGORIES as UpdateCategory[]
  const originalLength = mutableCategories.length
  mutableCategories.push(
    {
      id: 'bad-zero-soak',
      label: 'Invalid zero soak',
      source: 'test',
      soakDays: 0,
      targets: ['NPM'],
    },
    {
      id: 'bad-float-soak',
      label: 'Invalid float soak',
      source: 'test',
      soakDays: 1.5,
      targets: ['unique-test-target'],
    },
  )
  try {
    assert.deepEqual(findUpdateCategoryPolicyViolations(), [
      'bad-zero-soak has an invalid soak window: 0',
      'NPM belongs to both package-managers and bad-zero-soak',
      'bad-float-soak has an invalid soak window: 1.5',
    ])
  } finally {
    mutableCategories.length = originalLength
  }
  assert.deepEqual(findUpdateCategoryPolicyViolations(), [])
})

test('formatUpdateCategoryHelp formats one indented line per category', () => {
  const help = formatUpdateCategoryHelp()
  const lines = help.split('\n')
  assert.equal(lines.length, UPDATE_CATEGORIES.length)
  for (const [index, category] of UPDATE_CATEGORIES.entries()) {
    assert.equal(
      lines[index],
      `  ${category.label} (${category.soakDays}-day soak): ${category.targets.join(', ')} (${category.source})`,
    )
  }
})
