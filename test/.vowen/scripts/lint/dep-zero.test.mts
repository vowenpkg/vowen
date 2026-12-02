import assert from 'node:assert/strict'
import test from 'node:test'

import { declaresDepZero } from '../../../../.vowen/scripts/lint/dep-zero.mts'

test('declaresDepZero returns false on parse errors and empty files', () => {
  assert.equal(declaresDepZero('export const x = ('), false)
  assert.equal(declaresDepZero(''), false)
  assert.equal(declaresDepZero('import fs from "node:fs"\n'), false)
})

test('declaresDepZero recognizes dep-zero declarations in leading comments', () => {
  assert.equal(declaresDepZero('// dep-0 script\nexport const a = 1\n'), true)
  assert.equal(
    declaresDepZero('// dep-free helper\nexport const a = 1\n'),
    true,
  )
  assert.equal(
    declaresDepZero('/* dependency-free utility */\nexport const a = 1\n'),
    true,
  )
  assert.equal(
    declaresDepZero('/* dependency free utility */\nexport const a = 1\n'),
    true,
  )
  assert.equal(
    declaresDepZero('/** Zero-dependency module */\nexport const a = 1\n'),
    true,
  )
  assert.equal(
    declaresDepZero('// Zero dependencies required\nexport const a = 1\n'),
    true,
  )
  assert.equal(
    declaresDepZero('// zero-dep bootstrap\nexport const a = 1\n'),
    true,
  )
})

test('declaresDepZero recognizes bootstrap and node_modules unavailability notes', () => {
  assert.equal(
    declaresDepZero('// Runs before node_modules exists\nexport const a = 1\n'),
    true,
  )
  assert.equal(
    declaresDepZero(
      '// Executed before pnpm install finishes\nexport const a = 1\n',
    ),
    true,
  )
  assert.equal(
    declaresDepZero(
      '// Used when node_modules is unavailable\nexport const a = 1\n',
    ),
    true,
  )
  assert.equal(
    declaresDepZero('// Comment-only file with dep-0 marker\n'),
    true,
  )
})

test('declaresDepZero ignores declarations after the first statement or unrelated comments', () => {
  assert.equal(
    declaresDepZero(
      '// Normal header comment\nimport path from "node:path"\n// dep-0\n',
    ),
    false,
  )
  assert.equal(
    declaresDepZero(
      'const x = 1\n// dependency-free if called without options\n',
    ),
    false,
  )
})
