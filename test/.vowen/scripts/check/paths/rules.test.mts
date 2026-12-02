import assert from 'node:assert/strict'
import test from 'node:test'

import { checkRuleF } from '../../../../../.vowen/scripts/check/paths/rules.mts'
import {
  clearFindings,
  getFindings,
  pushFinding,
} from '../../../../../.vowen/scripts/check/paths/state.mts'

test('checkRuleF promotes Rule A findings sharing a literal shape across 2+ files', t => {
  t.after(() => clearFindings())
  clearFindings()

  // Non-Rule-A finding is untouched.
  pushFinding({
    rule: 'B',
    file: 'a.mts',
    line: 1,
    snippet: "path.join(dir, 'build', 'Final')",
    message: 'Rule B',
    fix: 'Fix B',
  })

  // Rule A finding with no single/double quoted literals (e.g. template) is skipped.
  pushFinding({
    rule: 'A',
    file: 'a.mts',
    line: 2,
    snippet: 'const p = `${root}/build/dev/out/Final`',
    message: 'Rule A template',
    fix: 'Fix A',
  })

  // Unique shape in a single file stays Rule A.
  pushFinding({
    rule: 'A',
    file: 'a.mts',
    line: 3,
    snippet: "path.join(dir, 'unique', 'Final')",
    message: 'Rule A unique',
    fix: 'Fix A',
  })

  // Same shape repeated twice in the SAME file stays Rule A.
  pushFinding({
    rule: 'A',
    file: 'same.mts',
    line: 10,
    snippet: 'path.join(dir, "sameOnly", "Final")',
    message: 'Rule A same 1',
    fix: 'Fix A',
  })
  pushFinding({
    rule: 'A',
    file: 'same.mts',
    line: 20,
    snippet: 'path.join(other, "sameOnly", "Final")',
    message: 'Rule A same 2',
    fix: 'Fix A',
  })

  // Same shape across TWO distinct files is promoted to Rule F.
  pushFinding({
    rule: 'A',
    file: 'file1.mts',
    line: 5,
    snippet: "path.join(root, 'build', 'Final')",
    message: 'Rule A 1',
    fix: 'Fix A',
  })
  pushFinding({
    rule: 'A',
    file: 'file2.mts',
    line: 8,
    snippet: "path.join(otherRoot, 'build', 'Final')",
    message: 'Rule A 2',
    fix: 'Fix A',
  })
  pushFinding({
    rule: 'A',
    file: 'file2.mts',
    line: 12,
    snippet: "path.join(thirdRoot, 'build', 'Final')",
    message: 'Rule A 3',
    fix: 'Fix A',
  })

  checkRuleF()

  const all = getFindings()
  assert.equal(all[0]?.rule, 'B')
  assert.equal(all[1]?.rule, 'A')
  assert.equal(all[2]?.rule, 'A')
  assert.equal(all[3]?.rule, 'A')
  assert.equal(all[4]?.rule, 'A')

  for (const promoted of [all[5]!, all[6]!, all[7]!]) {
    assert.equal(promoted.rule, 'F')
    assert.equal(
      promoted.message,
      "Same path shape constructed in 2 files (3 places): 'build','Final'",
    )
    assert.ok(promoted.fix.includes('Construct this path ONCE'))
  }
})
