import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createCoverageBudgetAllowance } from '../../../../../.vowen/scripts/cover/budget-allowances.mts'
import {
  readTestBudgets,
  resolveTestBudgets,
} from '../../../../../.vowen/scripts/test/budget/allowances.mts'

function writeRepoConfig(repoRoot: string, value: unknown): void {
  const configDir = path.join(repoRoot, '.config', 'repo')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(path.join(configDir, 'vowen.json'), JSON.stringify(value))
}

test('resolveTestBudgets resolves default and configured lane budgets', () => {
  const policy = resolveTestBudgets({
    configuredFast: 8000,
    today: '2026-06-01',
    allowances: {
      fast: createCoverageBudgetAllowance(15_000, 'measured local spike', {
        today: '2026-06-01',
      }),
    },
  })

  assert.equal(policy.baseMs.fast, 8000)
  assert.equal(policy.effectiveMs.fast, 15_000)
  assert.equal(policy.allowances.fast?.reason, 'measured local spike')
})

test('readTestBudgets returns default budgets when no vowen.json exists', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'test-budget-allowances-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const policy = readTestBudgets(dir)
  assert.deepEqual(policy.allowances, {})
  assert.equal(policy.effectiveMs.fast, policy.baseMs.fast)
})

test('readTestBudgets reads vitest allowances, configuredFast, and renewLane', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'test-budget-allowances-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeRepoConfig(dir, {
    vitest: {
      testBudgetMs: 7500,
      budgetAllowances: {
        fast: {
          maxMs: 12_000,
          reason: 'existing expired allowance',
          created: '2020-01-01',
          expires: '2020-02-01',
        },
        mid: {
          maxMs: 45_000,
          reason: 'steady mid allowance',
          created: '2020-01-01',
          expires: 'never',
        },
      },
    },
  })

  assert.throws(() => readTestBudgets(dir), /Invalid coverage budget allowance/)

  const renewed = readTestBudgets(dir, { renewLane: 'fast' })
  assert.equal(renewed.baseMs.fast, 7500)
  assert.equal(renewed.effectiveMs.fast, 7500)
  assert.equal(renewed.allowances.fast, undefined)
  assert.equal(renewed.effectiveMs.mid, 45_000)
})

test('readTestBudgets handles missing vitest section and non-numeric testBudgetMs', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'test-budget-allowances-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeRepoConfig(dir, {})
  const emptyPolicy = readTestBudgets(dir)
  assert.equal(emptyPolicy.baseMs.fast, 10_000)

  writeRepoConfig(dir, { vitest: { testBudgetMs: 'fast' } })
  const nonNumericPolicy = readTestBudgets(dir)
  assert.equal(nonNumericPolicy.baseMs.fast, 10_000)
})

test('readTestBudgets rejects non-object root or vitest configuration', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'test-budget-allowances-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeRepoConfig(dir, ['not-an-object'])
  assert.throws(
    () => readTestBudgets(dir),
    /Where: repository configuration\. Saw: a non-object value; wanted an object/,
  )

  writeRepoConfig(dir, { vitest: 'invalid' })
  assert.throws(
    () => readTestBudgets(dir),
    /Where: vitest configuration\. Saw: a non-object value; wanted an object/,
  )
})
