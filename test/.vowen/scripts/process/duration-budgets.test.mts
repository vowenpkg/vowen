import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DURATION_BUDGETS,
  budgetFor,
  timeoutHintFor,
} from '../../../../.vowen/scripts/process/duration-budgets.mts'

test('DURATION_BUDGETS entries have positive budgets, reasons, and patterns', () => {
  assert.ok(DURATION_BUDGETS.length > 0)
  for (const entry of DURATION_BUDGETS) {
    assert.ok(entry.budgetMs > 0)
    assert.ok(entry.because.length > 0)
    assert.ok(entry.pattern instanceof RegExp)
  }
})

test('budgetFor matches known slow commands in specificity order', () => {
  assert.equal(budgetFor('pnpm test')?.budgetMs, 600_000)
  assert.equal(budgetFor('pnpm run test  ')?.budgetMs, 600_000)
  assert.equal(budgetFor('pnpm run type')?.budgetMs, 300_000)
  assert.equal(budgetFor('pnpm run preflight')?.budgetMs, 1_800_000)
  assert.equal(budgetFor('pnpm run fix --all')?.budgetMs, 300_000)
  assert.equal(budgetFor('pnpm run lint --all')?.budgetMs, 300_000)
  assert.equal(budgetFor('pnpm run cover')?.budgetMs, 1_200_000)
  assert.equal(budgetFor('pnpm install')?.budgetMs, 900_000)
  assert.equal(budgetFor('pnpm i')?.budgetMs, 900_000)
  assert.equal(budgetFor('pnpm test packages/foo')?.budgetMs, 240_000)
  assert.equal(budgetFor('pnpm run test test/unit')?.budgetMs, 240_000)
  assert.equal(budgetFor('node --version'), undefined)
})

test('timeoutHintFor returns undefined when command is unknown or timeout is adequate', () => {
  assert.equal(timeoutHintFor('node --version', 1000), undefined)
  assert.equal(timeoutHintFor('pnpm test', 600_000), undefined)
  assert.equal(timeoutHintFor('pnpm test', 700_000), undefined)
})

test('timeoutHintFor formats actionable hint when planned timeout is below budget', () => {
  const hint = timeoutHintFor('pnpm test packages/foo', 120_000)
  assert.ok(hint !== undefined)
  assert.match(hint, /~240s/)
  assert.match(hint, /time out at 120s/)
  assert.match(hint, /timeout 240000/)
  assert.match(hint, /Where: /)
})
